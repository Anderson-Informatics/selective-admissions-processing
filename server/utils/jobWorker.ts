import mongoose from 'mongoose'
import { ESSAY_JOB_TYPES, JobModel, type Job, type JobStatus } from '../models/Job'
import { HSPTUploadModel } from '../models/HSPTUpload'
import { GpaUploadModel } from '../models/GpaUpload'
import { runJob } from './jobs'
import type { SubmittableClientConfig } from './submittable'

export interface JobWorkerConfig {
  mongodbUri: string
  submittable: SubmittableClientConfig
  hereApiKey?: string
  registrationApiKey?: string
  registrationBaseUrl?: string
  maxAttempts?: number
}

async function connectWorkerDb(uri: string) {
  if (mongoose.connection.readyState === 1) return
  await mongoose.connect(uri)
}

interface GpaDocumentChildSubmission { state?: string, submissionId: string, skippedReason?: string }
type JobDocument = Omit<Job, 'result'> & { _id: unknown, result?: Record<string, unknown> & { submissions?: GpaDocumentChildSubmission[] } }

async function updateGpaDocumentParentJob(parentJobId: string, parent: JobDocument, children: JobDocument[]) {
  const numberResult = (child: JobDocument, key: string) => Number(child.result?.[key] || 0)
  const batches = children.map((child, index) => ({
    batchIndex: child.payload?.batchIndex ?? index + 1,
    childJobId: String(child._id),
    status: child.status,
    submissions: numberResult(child, 'total') || child.payload?.submissionIds?.length || 0,
    processed: numberResult(child, 'processed'),
    error: child.error
  }))
  const completed = children.filter(child => child.status === 'completed').length
  const failed = children.filter(child => child.status === 'failed').length
  const running = children.some(child => child.status === 'running')
  const status: JobStatus = failed ? 'failed' : completed === children.length ? 'completed' : running ? 'running' : 'waiting'
  const terminal = status === 'completed' || status === 'failed'
  const result = {
    total: Number(parent.result?.total || children.reduce((sum, child) => sum + (child.payload?.submissionIds?.length || 0), 0)),
    processed: children.reduce((sum, child) => sum + numberResult(child, 'processed'), 0),
    readyForCalculation: children.reduce((sum, child) => sum + numberResult(child, 'readyForCalculation'), 0),
    incomplete: children.reduce((sum, child) => sum + numberResult(child, 'incomplete'), 0),
    documentErrors: children.reduce((sum, child) => sum + numberResult(child, 'documentErrors'), 0),
    skipped: children.reduce((sum, child) => sum + numberResult(child, 'skipped'), 0),
    dryRun: parent.payload?.dryRun === true,
    batches,
    errors: children.flatMap(child => (child.result?.submissions || [])
      .filter(submission => submission.state === 'error')
      .map(submission => ({ batchIndex: child.payload?.batchIndex, ...submission })))
      .slice(0, 250)
  }
  await JobModel.findByIdAndUpdate(parentJobId, {
    $set: {
      status,
      result,
      progress: {
        phase: terminal ? status : 'processing',
        total: result.total,
        processed: result.processed,
        percent: result.total ? Math.min(100, Math.round((result.processed / result.total) * 100)) : 100,
        message: terminal ? `Processed ${result.processed} of ${result.total} submissions` : `Processed ${result.processed} of ${result.total} submissions across ${children.length} batches`
      },
      ...(terminal ? { completedAt: new Date() } : {})
    }
  })
}

export async function updateParentJob(parentJobId: string) {
  const [parent, children] = await Promise.all([
    JobModel.findById(parentJobId).lean(),
    JobModel.find({ parentJobId }).sort({ createdAt: 1 }).lean()
  ])
  if (!parent) return
  if (parent.type === 'gpa_documents_process') return updateGpaDocumentParentJob(parentJobId, parent as JobDocument, children as JobDocument[])

  const forms = children.map(child => ({
    formId: child.formId || '',
    formName: child.formName || child.formId || '',
    childJobId: String(child._id),
    status: child.status,
    entries: child.result?.entries || 0,
    error: child.error
  }))
  const completed = children.filter(child => child.status === 'completed').length
  const failed = children.filter(child => child.status === 'failed').length
  const running = children.some(child => child.status === 'running')
  const total = children.length
  const status: JobStatus = failed ? 'failed' : completed === total ? 'completed' : running ? 'running' : 'waiting'
  const terminal = status === 'completed' || status === 'failed'

  await JobModel.findByIdAndUpdate(parentJobId, {
    $set: {
      status,
      result: {
        ...parent.result,
        forms,
        entries: forms.reduce((sum, form) => sum + form.entries, 0)
      },
      progress: {
        phase: terminal ? status : 'extracting',
        total,
        processed: completed,
        percent: total ? Math.round((completed / total) * 100) : 100,
        message: failed ? `${failed} of ${total} forms failed` : `Extracted ${completed} of ${total} forms`
      },
      ...(terminal ? { completedAt: new Date() } : {})
    }
  })
}

export async function processQueuedJob(jobId: string, config: JobWorkerConfig) {
  await connectWorkerDb(config.mongodbUri)
  const now = new Date()
  const job = await JobModel.findOneAndUpdate(
    {
      _id: jobId,
      status: 'pending',
      leaseExpiresAt: { $gt: now }
    },
    {
      $set: { status: 'running', startedAt: now, error: undefined, workerSettled: false },
      $inc: { attempts: 1 }
    },
    { returnDocument: 'after' }
  )

  if (!job) return { claimed: false }
  if (job.parentJobId) await updateParentJob(String(job.parentJobId))

  const heartbeat = setInterval(() => {
    void JobModel.updateOne(
      { _id: job._id, status: 'running' },
      { $set: { leaseExpiresAt: new Date(Date.now() + 16 * 60_000) } }
    ).catch(error => console.error(`Failed to renew lease for job ${job._id}`, error))
  }, 60_000)

  try {
    const uploadRecovery: Record<string, { field: string, status: 'previewing' | 'confirming' | 'importing' }> = {
      hspt_upload_preview: { field: 'previewJobId', status: 'previewing' },
      hspt_upload_commit: { field: 'commitJobId', status: 'confirming' },
      dpscd_gpa_import: { field: 'importJobId', status: 'importing' },
      optin_gpa_preview: { field: 'previewJobId', status: 'previewing' },
      optin_gpa_commit: { field: 'commitJobId', status: 'confirming' }
    }
    const recovery = uploadRecovery[job.type]
    if (job.attempts > 1 && recovery && job.payload?.uploadId) {
      const filter = { _id: job.payload.uploadId, cycleId: job.cycleId, [recovery.field]: job._id, status: 'failed' as const }
      const update = { $set: { status: recovery.status, error: undefined } }
      if (job.type.startsWith('hspt_')) await HSPTUploadModel.updateOne(filter, update)
      else await GpaUploadModel.updateOne(filter, update)
    }
    await runJob(job, { submittable: config.submittable, hereApiKey: config.hereApiKey, registrationApiKey: config.registrationApiKey, registrationBaseUrl: config.registrationBaseUrl })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    const externalScheduled = !!job.scheduleRunId && (job.type === 'run_routing' || ESSAY_JOB_TYPES.includes(job.type))
    const exhausted = externalScheduled || job.attempts >= (config.maxAttempts || 3)
    if (exhausted && (job.routingLock || job.essayLock)) await JobModel.updateOne({ _id: job._id }, { $unset: { routingLock: 1, essayLock: 1 } })
    if (exhausted && job.scheduleRunId) await JobModel.updateOne({ _id: job._id }, { $set: { status: 'failed', workerSettled: true, completedAt: new Date(), error: message } })
    if (!exhausted) {
      await JobModel.findByIdAndUpdate(job._id, {
        $set: {
          status: 'pending',
          error: message,
          completedAt: undefined,
          leaseExpiresAt: new Date(0)
        }
      })
    }
  } finally {
    clearInterval(heartbeat)
    if (job.scheduleRunId) await JobModel.updateOne({ _id: job._id }, { $set: { workerSettled: true } })
  }

  if (job.parentJobId) await updateParentJob(String(job.parentJobId))
  return { claimed: true }
}
