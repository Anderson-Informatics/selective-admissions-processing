import mongoose from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobModel } from '../models/Job'
import { HSPTUploadModel } from '../models/HSPTUpload'
import { GpaUploadModel } from '../models/GpaUpload'
import { runJob } from './jobs'
import { processQueuedJob, updateParentJob } from './jobWorker'

vi.mock('./jobs', () => ({ runJob: vi.fn() }))
const config = { mongodbUri: 'mongodb://example.test/fixture', submittable: { apiKey: 'fixture' }, maxAttempts: 3 }

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose)
  vi.spyOn(JobModel, 'findOneAndUpdate').mockResolvedValue(null)
  vi.spyOn(JobModel, 'findByIdAndUpdate').mockResolvedValue(null)
  vi.spyOn(HSPTUploadModel, 'updateOne').mockResolvedValue({} as never)
  vi.spyOn(GpaUploadModel, 'updateOne').mockResolvedValue({} as never)
})

afterEach(() => vi.useRealTimers())

describe('job worker', () => {
  it('does not execute a duplicate or unleased delivery', async () => {
    await expect(processQueuedJob('job-1', config)).resolves.toEqual({ claimed: false })
    expect(runJob).not.toHaveBeenCalled()
    expect(JobModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'job-1', status: 'pending', leaseExpiresAt: { $gt: expect.any(Date) } },
      { $set: { status: 'running', startedAt: expect.any(Date), error: undefined, workerSettled: false }, $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    )
  })

  it('requeues a failed attempt and clears its heartbeat', async () => {
    vi.useFakeTimers()
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({ _id: 'job-1', attempts: 1 } as never)
    vi.mocked(runJob).mockRejectedValueOnce(new Error('temporary failure'))
    await expect(processQueuedJob('job-1', config)).resolves.toEqual({ claimed: true })
    expect(JobModel.findByIdAndUpdate).toHaveBeenCalledWith('job-1', { $set: {
      status: 'pending', error: 'temporary failure', completedAt: undefined, leaseExpiresAt: new Date(0)
    } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not requeue an exhausted attempt', async () => {
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({ _id: 'job-1', attempts: 3 } as never)
    vi.mocked(runJob).mockRejectedValueOnce(new Error('permanent failure'))
    await processQueuedJob('job-1', config)
    expect(JobModel.findByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('releases the cycle routing lock after exhausted retries', async () => {
    vi.spyOn(JobModel, 'updateOne').mockResolvedValue({} as never)
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({ _id: 'job-1', attempts: 3, routingLock: 'cycle-1' } as never)
    vi.mocked(runJob).mockRejectedValueOnce(new Error('permanent failure'))
    await processQueuedJob('job-1', config)
    expect(JobModel.updateOne).toHaveBeenCalledWith({ _id: 'job-1' }, { $unset: { routingLock: 1, essayLock: 1 } })
  })

  it('does not automatically replay failed scheduled external actions', async () => {
    vi.spyOn(JobModel, 'updateOne').mockResolvedValue({} as never)
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({ _id: 'job-1', attempts: 1, type: 'essay_begin_scoring', scheduleRunId: 'run', essayLock: 'cycle' } as never)
    vi.mocked(runJob).mockRejectedValueOnce(new Error('ambiguous external response'))
    await processQueuedJob('job-1', config)
    expect(JobModel.findByIdAndUpdate).not.toHaveBeenCalled()
    expect(JobModel.updateOne).toHaveBeenCalledWith({ _id: 'job-1' }, { $set: expect.objectContaining({ status: 'failed', workerSettled: true, error: 'ambiguous external response' }) })
  })

  it.each([
    ['hspt_upload_preview', HSPTUploadModel, 'previewJobId', 'previewing'],
    ['hspt_upload_commit', HSPTUploadModel, 'commitJobId', 'confirming'],
    ['dpscd_gpa_import', GpaUploadModel, 'importJobId', 'importing'],
    ['optin_gpa_preview', GpaUploadModel, 'previewJobId', 'previewing'],
    ['optin_gpa_commit', GpaUploadModel, 'commitJobId', 'confirming']
  ] as const)('restores a failed %s upload only for its recorded retry job', async (type, model, jobField, status) => {
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({
      _id: 'job-1', cycleId: 'cycle-1', attempts: 2, type, payload: { uploadId: 'upload-1' }
    } as never)
    await processQueuedJob('job-1', config)
    expect(model.updateOne).toHaveBeenCalledExactlyOnceWith(
      { _id: 'upload-1', cycleId: 'cycle-1', [jobField]: 'job-1', status: 'failed' },
      { $set: { status, error: undefined } }
    )
    expect(vi.mocked(model.updateOne).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(runJob).mock.invocationCallOrder[0]!)
  })

  it('does not reset upload status on the first attempt', async () => {
    vi.mocked(JobModel.findOneAndUpdate).mockResolvedValue({
      _id: 'job-1', cycleId: 'cycle-1', attempts: 1, type: 'hspt_upload_commit', payload: { uploadId: 'upload-1' }
    } as never)
    await processQueuedJob('job-1', config)
    expect(HSPTUploadModel.updateOne).not.toHaveBeenCalled()
    expect(GpaUploadModel.updateOne).not.toHaveBeenCalled()
  })

  it('aggregates child progress and records partial failure on the parent', async () => {
    vi.spyOn(JobModel, 'findById').mockReturnValue({ lean: async () => ({ result: { retained: true } }) } as never)
    vi.spyOn(JobModel, 'find').mockReturnValue({ sort: () => ({ lean: async () => [
      { _id: 'child-1', formId: 'form-1', status: 'completed', result: { entries: 10 } },
      { _id: 'child-2', formId: 'form-2', status: 'failed', error: 'upstream unavailable' }
    ] }) } as never)
    await updateParentJob('parent-1')
    expect(JobModel.find).toHaveBeenCalledWith({ parentJobId: 'parent-1' })
    expect(JobModel.findByIdAndUpdate).toHaveBeenCalledWith('parent-1', { $set: expect.objectContaining({
      status: 'failed', result: expect.objectContaining({ retained: true, entries: 10 }),
      progress: expect.objectContaining({ processed: 1, total: 2, percent: 50 }), completedAt: expect.any(Date)
    }) })
  })

  it('aggregates GPA document child batches into one parent result', async () => {
    vi.spyOn(JobModel, 'findById').mockReturnValue({ lean: async () => ({ type: 'gpa_documents_process', payload: { dryRun: false }, result: { total: 70 } }) } as never)
    vi.spyOn(JobModel, 'find').mockReturnValue({ sort: () => ({ lean: async () => [
      { _id: 'child-1', status: 'completed', payload: { batchIndex: 1, submissionIds: ['a'] }, result: { total: 35, processed: 35, readyForCalculation: 10, incomplete: 20, documentErrors: 5, skipped: 0, submissions: [] } },
      { _id: 'child-2', status: 'completed', payload: { batchIndex: 2, submissionIds: ['b'] }, result: { total: 35, processed: 35, readyForCalculation: 15, incomplete: 15, documentErrors: 4, skipped: 1, submissions: [{ submissionId: 'bad', state: 'error', skippedReason: 'provider failed' }] } }
    ] }) } as never)
    await updateParentJob('parent-1')
    expect(JobModel.findByIdAndUpdate).toHaveBeenCalledWith('parent-1', { $set: expect.objectContaining({
      status: 'completed',
      result: expect.objectContaining({ total: 70, processed: 70, readyForCalculation: 25, incomplete: 35, documentErrors: 9, skipped: 1, errors: [{ batchIndex: 2, submissionId: 'bad', state: 'error', skippedReason: 'provider failed' }] }),
      progress: expect.objectContaining({ processed: 70, total: 70, percent: 100 }),
      completedAt: expect.any(Date)
    }) })
  })
})
