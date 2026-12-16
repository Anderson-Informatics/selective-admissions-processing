import { beforeEach, describe, expect, it, vi } from 'vitest'
import { processGpaDocumentsForSubmission } from './gpaDocumentRun'

const mocks = vi.hoisted(() => ({ submission: vi.fn(), application: vi.fn(), metadata: vi.fn(), findRun: vi.fn(), create: vi.fn(), update: vi.fn(), refs: vi.fn(), stage: vi.fn(), audit: vi.fn(), extract: vi.fn() }))
vi.mock('../models/Submission', () => ({ SubmissionModel: { findOne: mocks.submission } }))
vi.mock('../models/Application', () => ({ ApplicationModel: { findById: mocks.application } }))
vi.mock('../models/Metadata', () => ({ MetadataModel: { findOne: mocks.metadata } }))
vi.mock('../models/GpaDocumentRun', () => ({ GpaDocumentRunModel: { findOne: mocks.findRun, create: mocks.create, updateMany: mocks.update } }))
vi.mock('./gpaDocumentFiles', () => ({ loadGpaFileRefs: mocks.refs, stageFile: mocks.stage }))
vi.mock('./disclosureAudit', () => ({ recordDisclosure: mocks.audit }))
const provider = { name: 'test', extract: mocks.extract }
const options = { cycleId: 'c', submissionId: 's', provider }
const ref = { fileId: 'file', entryId: 'entry', fileName: 'report.pdf', formFieldId: 'upload' }

const extraction = {
  studentName: 'Jane Doe',
  schoolName: 'School',
  legible: true,
  schoolYears: [
    { schoolYear: '2024-25', coverage: 1, periods: [{ label: 'Annual', start: 0, end: 1 }] },
    { schoolYear: '2025-26', coverage: 1, periods: [{ label: 'Annual', start: 0, end: 1 }] },
    { schoolYear: '2026-27', coverage: 0.25, periods: [{ label: 'Q1', start: 0, end: 0.25 }] }
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.submission.mockReturnValue({ lean: async () => ({ submissionId: 's', applicationId: 'a', mappedFields: { FirstName: 'Jane', LastName: 'Doe' }, labelIds: ['ood'] }) })
  mocks.application.mockReturnValue({ select: () => ({ lean: async () => ({ scoring: { gpaDocuments: { enabled: true, uploadFieldIds: ['upload'] } }, rounds: [] }) }) })
  mocks.metadata.mockImplementation(query => ({ select: () => ({ lean: async () => query.name.$regex.includes('ood') ? { externalId: 'ood' } : undefined }) }))
  mocks.refs.mockResolvedValue({ refs: [ref], issues: [] })
  mocks.stage.mockImplementation(async () => ({ staged: { ...ref, bytes: Buffer.from('document'), sha256: 'hash' }, issues: [] }))
  mocks.audit.mockResolvedValue(undefined)
  mocks.extract.mockResolvedValue({ extraction, model: 'test-model' })
  mocks.findRun.mockReturnValue({ sort: () => ({ lean: async () => ({ revision: 1, attempts: 1 }) }) })
  mocks.create.mockResolvedValue({ _id: 'new-run' })
  mocks.update.mockResolvedValue({})
})

describe('advisory document completeness processing', () => {
  it('audits before extraction and saves completeness evidence before superseding history', async () => {
    expect(await processGpaDocumentsForSubmission(options)).toMatchObject({ state: 'analyzed', runId: 'new-run', completion: { estimatedStatus: 'ready_for_calculation', filesProcessed: 1 } })
    expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(mocks.extract.mock.invocationCallOrder[0]!)
    expect(mocks.extract).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'file' }), { expectedSchoolYears: ['2024-25', '2025-26', '2026-27'] })
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ state: 'analyzed', revision: 2, completion: expect.objectContaining({ estimatedStatus: 'ready_for_calculation', totalYearsAvailable: 2.25 }) }))
    expect(mocks.create.mock.invocationCallOrder[0]).toBeLessThan(mocks.update.mock.invocationCallOrder[0]!)
  })
  it('does not disclose or persist on dry runs', async () => {
    expect(await processGpaDocumentsForSubmission({ ...options, dryRun: true })).toMatchObject({ state: 'dry_run' })
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })
  it('fails closed if auditing fails', async () => {
    mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'))
    await expect(processGpaDocumentsForSubmission(options)).rejects.toThrow('audit unavailable')
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })
  it('retains the current run when persistence fails', async () => {
    mocks.create.mockRejectedValueOnce(new Error('write failed'))
    await expect(processGpaDocumentsForSubmission(options)).rejects.toThrow('write failed')
    expect(mocks.update).not.toHaveBeenCalled()
  })
  it('records provider failures as document errors', async () => {
    mocks.extract.mockRejectedValueOnce(new Error('provider unavailable'))
    expect(await processGpaDocumentsForSubmission(options)).toMatchObject({ completion: { estimatedStatus: 'document_errors' } })
  })
  it('marks partial coverage incomplete without a document error', async () => {
    mocks.extract.mockResolvedValueOnce({ extraction: { ...extraction, schoolYears: [{ schoolYear: '2025-26', coverage: 0.5, periods: [{ label: 'Semester 1', start: 0, end: 0.5 }] }] }, model: 'test-model' })
    expect(await processGpaDocumentsForSubmission(options)).toMatchObject({ completion: { estimatedStatus: 'incomplete', totalYearsAvailable: 0.5, missingSchoolYears: ['2024-25', '2026-27'] } })
  })
  it('skips withdrawn submissions before any document work', async () => {
    mocks.submission.mockReturnValue({ lean: async () => ({ status: 'Withdrawn' }) })
    expect(await processGpaDocumentsForSubmission(options)).toMatchObject({ state: 'skipped', skippedReason: 'withdrawn' })
    expect(mocks.refs).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})
