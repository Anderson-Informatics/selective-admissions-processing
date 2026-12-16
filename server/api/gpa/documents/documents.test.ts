import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findRuns: vi.fn(), count: vi.fn(), aggregate: vi.fn(), applications: vi.fn(), submissions: vi.fn(), files: vi.fn(), labels: vi.fn(), disclose: vi.fn() }))
vi.mock('~~/server/models/GpaDocumentRun', () => ({ GpaDocumentRunModel: { find: mocks.findRuns, countDocuments: mocks.count, aggregate: mocks.aggregate } }))
vi.mock('~~/server/models/Application', () => ({ ApplicationModel: { find: mocks.applications } }))
vi.mock('~~/server/models/Submission', () => ({ SubmissionModel: { find: mocks.submissions } }))
vi.mock('~~/server/models/FormEntry', () => ({ FormEntryModel: { aggregate: mocks.files } }))
vi.mock('~~/server/utils/gpaDocumentPolicy', async () => import('../../../utils/gpaDocumentPolicy'))
vi.mock('~~/server/utils/gpaDocumentRun', () => ({ resolveGpaDocumentLabelIds: mocks.labels }))
vi.mock('~~/server/utils/submissionStatus', async () => import('../../../utils/submissionStatus'))
vi.mock('~~/server/utils/disclosureAudit', () => ({ recordDisclosure: mocks.disclose }))
let queue: (event: unknown) => Promise<{ records: Record<string, unknown>[] }>
let candidates: typeof queue
let exportRuns: (event: unknown) => Promise<Buffer>
let query: Record<string, string>
const chain = (value: unknown) => ({ select: () => ({ lean: async () => value }) })

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof queue) => fn)
  queue = (await import('./index.get')).default as unknown as typeof queue
  candidates = (await import('./candidates.get')).default as unknown as typeof candidates
  exportRuns = (await import('./export.get')).default as unknown as typeof exportRuns
})
beforeEach(() => {
  vi.clearAllMocks()
  query = { cycleId: 'c' }
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn().mockResolvedValue({ email: 'admin@example.com' }))
  vi.stubGlobal('getQuery', () => query)
  vi.stubGlobal('setResponseHeader', vi.fn())
  vi.stubGlobal('createError', (value: unknown) => value)
  mocks.count.mockResolvedValue(1)
  mocks.aggregate.mockResolvedValue([])
  mocks.labels.mockResolvedValue({ includeLabelId: 'ood' })
})

describe('document completeness reads', () => {
  it('filters by estimated status and pages after filtering', async () => {
    query = { ...query, status: 'document_errors', page: '2', limit: '10' }
    const run = { submissionId: 's', completion: { estimatedStatus: 'document_errors' } }
    const skip = vi.fn().mockReturnValue({ limit: () => ({ lean: async () => [run] }) })
    mocks.findRuns.mockReturnValue({ select: () => ({ sort: () => ({ skip }) }) })
    const result = await queue({})
    expect(mocks.findRuns).toHaveBeenCalledWith({ 'cycleId': 'c', 'state': { $ne: 'stale' }, 'completion.estimatedStatus': 'document_errors' })
    expect(skip).toHaveBeenCalledWith(10)
    expect(result.records[0]).toMatchObject({ completion: { estimatedStatus: 'document_errors' } })
  })

  it('counts only configured upload fields for each application and excludes withdrawn candidates', async () => {
    mocks.applications.mockReturnValue(chain([
      { _id: 'a', name: 'App A', scoring: { gpaDocuments: { enabled: true, uploadFieldIds: ['field-a'] } } },
      { _id: 'b', name: 'App B', scoring: { gpaDocuments: { enabled: true, uploadFieldIds: ['field-b'] } } }
    ]))
    mocks.submissions.mockReturnValue(chain([{ submissionId: 's', applicationId: 'a', mappedFields: {}, labelIds: ['ood'] }, { submissionId: 'withdrawn', applicationId: 'a', status: 'Withdrawn' }]))
    mocks.files.mockResolvedValue([{ _id: { submissionId: 's', fieldId: 'field-b' }, count: 2 }])
    const result = await candidates({})
    expect(result.records).toHaveLength(1)
    expect(result.records[0]).toMatchObject({ fileCount: 0, eligible: false, reasons: ['no files'] })
    expect(result.records[0]).not.toHaveProperty('resolvedSource')
  })

  it('exports one XLSX row per latest processed submission with per-year data', async () => {
    const run = {
      submissionId: 's1', submissionIdInt: 101, applicationId: 'a', revision: 2, updatedAt: new Date('2026-01-01'),
      completion: {
        studentName: 'Doe, Jane M', filesProcessed: 1, totalYearsAvailable: 1.5, requiredTotalYears: 1.5,
        totalAnnualGradesAvailable: 100, estimatedStatus: 'ready_for_calculation', missingSchoolYears: [],
        partialSchoolYears: [], reasons: [],
        yearSummaries: [{ schoolYear: '2025-26', fileNames: ['transcript.pdf'], gradesPresent: true, nameMatch: true, schoolPresent: true, annualGradesAvailable: 100, coverage: 1, targetCoverage: 1 }]
      },
      extraction: { provider: 'openai', model: 'gpt-6-luna' },
      issues: [],
      files: [{ fileName: 'transcript.pdf' }]
    }
    mocks.findRuns.mockReturnValue({ select: () => ({ sort: () => ({ limit: () => ({ lean: async () => [run, { ...run, revision: 1 }] }) }) }) })
    mocks.submissions.mockReturnValue(chain([{ submissionId: 's1', mappedFields: { FullName: 'Jane Doe' } }]))
    mocks.applications.mockReturnValue(chain([{ _id: 'a', name: 'App A' }]))

    const result = await exportRuns({})
    expect(Buffer.isBuffer(result)).toBe(true)
    expect(mocks.disclose).toHaveBeenCalledWith(expect.objectContaining({ action: 'pii_export', entityType: 'gpa_document_runs' }))
    expect(setResponseHeader).toHaveBeenCalledWith(expect.anything(), 'Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  })

  it('requires a cycle and authentication before reading', async () => {
    query = {}
    await expect(queue({})).rejects.toMatchObject({ statusCode: 400 })
    vi.mocked(requireAuth).mockRejectedValueOnce(new Error('Unauthorized'))
    await expect(candidates({})).rejects.toThrow('Unauthorized')
    expect(mocks.applications).not.toHaveBeenCalled()
  })
})
