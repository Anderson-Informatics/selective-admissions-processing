import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JobModel } from '../models/Job'
import { importDpscdGpaRecords } from './gpa'
import { syncGpaStatusLabels } from './gpaStatusLabels'
import { syncGpaBonusLabel } from './gpaBonusLabelSync'
import { clearWithdrawnStatusLabels } from './withdrawnStatusLabels'
import { refreshReviewCompletion } from './reviewCompletionRefresh'
import { runJob } from './jobs'
import { processGpaDocumentsForSubmission } from './gpaDocumentRun'

vi.mock('./gpaDocumentRun', () => ({ processGpaDocumentsForSubmission: vi.fn() }))

vi.mock('./gpa', () => ({ importDpscdGpaRecords: vi.fn(), commitOptInGpaUpload: vi.fn(), previewOptInGpaUpload: vi.fn() }))
vi.mock('./gpaStatusLabels', () => ({ syncGpaStatusLabels: vi.fn() }))
vi.mock('./gpaBonusLabelSync', () => ({ syncGpaBonusLabel: vi.fn() }))
vi.mock('./withdrawnStatusLabels', () => ({ clearWithdrawnStatusLabels: vi.fn() }))
vi.mock('./reviewCompletionRefresh', () => ({ refreshReviewCompletion: vi.fn() }))

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(JobModel, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ progress: {} }) }) } as never)
  vi.spyOn(JobModel, 'findByIdAndUpdate').mockResolvedValue({} as never)
  vi.spyOn(JobModel, 'create').mockResolvedValue({} as never)
  vi.mocked(importDpscdGpaRecords).mockResolvedValue({ processed: 1, matched: 1, inserted: 0, updated: 0, unmatched: 0, skippedWithdrawn: 0, warnings: [], errors: [] })
  vi.mocked(refreshReviewCompletion).mockResolvedValue({ processed: 1, updated: 1, dryRun: false, diagnostics: [] } as never)
  vi.mocked(syncGpaStatusLabels).mockResolvedValue({ dryRun: false, applications: 1, applicationsSkipped: 0, applicationsFailed: 0, submissions: 1, labelsAdded: 1, labelsRemoved: 0, unchanged: 0, skipped: 0, failures: [] })
  vi.mocked(syncGpaBonusLabel).mockResolvedValue({ dryRun: false, labelResolved: true, submissions: 1, eligible: 1, labelsAdded: 1, labelsRemoved: 0, unchanged: 0, failures: [] })
  vi.mocked(clearWithdrawnStatusLabels).mockResolvedValue({ dryRun: false, submissions: 0, managedLabels: 0, labelsRemoved: 0, unchanged: 0, failures: [] })
})

describe('advisory document jobs', () => {
  it('never queues completion refresh or synchronizes labels', async () => {
    vi.clearAllMocks()
    vi.mocked(processGpaDocumentsForSubmission).mockResolvedValue({ submissionId: 's', state: 'analyzed', assessment: 'appears_complete', issues: 0, coreGpa: 4 })
    await runJob({ _id: 'doc-job', type: 'gpa_documents_process', cycleId: 'c', payload: { submissionIds: ['s'] } } as never)
    expect(processGpaDocumentsForSubmission).toHaveBeenCalledOnce()
    expect(JobModel.create).not.toHaveBeenCalled()
    expect(refreshReviewCompletion).not.toHaveBeenCalled()
    expect(syncGpaStatusLabels).not.toHaveBeenCalled()
    expect(syncGpaBonusLabel).not.toHaveBeenCalled()
  })
})

describe('DPSCD import jobs', () => {
  it.each([true, false])('only queues completion refresh for a real import (dryRun=%s)', async (dryRun) => {
    await runJob({ _id: 'j1', type: 'dpscd_gpa_import', cycleId: 'c1', payload: { uploadId: 'u1', dryRun } } as never)
    expect(importDpscdGpaRecords).toHaveBeenCalledWith('u1', 'j1', expect.any(Function), dryRun)
    if (dryRun) expect(JobModel.create).not.toHaveBeenCalled()
    else expect(JobModel.create).toHaveBeenCalledWith(expect.objectContaining({ type: 'refresh_review_completion', cycleId: 'c1' }))
  })
})

describe('GPA status label jobs', () => {
  it.each([true, false])('cleans withdrawn labels and syncs GPA labels only after a real refresh (dryRun=%s)', async (dryRun) => {
    await runJob({ _id: 'j2', type: 'refresh_review_completion', cycleId: 'c1', createdBy: 'tester', payload: { dryRun } } as never)
    expect(clearWithdrawnStatusLabels).toHaveBeenCalledWith(expect.objectContaining({ cycleId: 'c1', dryRun }))
    expect(syncGpaBonusLabel).toHaveBeenCalledWith(expect.objectContaining({ cycleId: 'c1', dryRun }))
    if (dryRun) expect(syncGpaStatusLabels).not.toHaveBeenCalled()
    else expect(syncGpaStatusLabels).toHaveBeenCalledWith(expect.objectContaining({ cycleId: 'c1' }))
  })

  it('runs the standalone GPA label sync with its payload', async () => {
    await runJob({ _id: 'j3', type: 'gpa_status_label_sync', cycleId: 'c1', createdBy: 'tester', payload: { applicationId: 'app-a', dryRun: true } } as never)
    expect(syncGpaStatusLabels).toHaveBeenCalledWith(expect.objectContaining({ cycleId: 'c1', applicationId: 'app-a', dryRun: true }))
  })
})
