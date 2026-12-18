import mongoose, { Schema, type Types } from 'mongoose'

export type JobType = 'metadata_sync' | 'submission_extraction' | 'submission_extraction_form' | 'form_response_mapping' | 'run_validation' | 'refresh_review_completion' | 'gpa_status_label_sync' | 'run_routing' | 'score_compilation' | 'hspt_upload_preview' | 'hspt_upload_commit' | 'catchment_lookup' | 'dpscd_gpa_import' | 'optin_gpa_preview' | 'optin_gpa_commit' | 'hs_gpa_import' | 'essay_begin_scoring' | 'essay_update_scoring' | 'essay_finish_scoring' | 'essay_unassign_reviewers' | 'registration_sync' | 'exam_schedule_finalize' | 'exam_schedule_reschedule' | 'editing_reminder_send' | 'bulk_label_apply' | 'gpa_documents_process'

export const ESSAY_JOB_TYPES: JobType[] = ['essay_begin_scoring', 'essay_update_scoring', 'essay_finish_scoring', 'essay_unassign_reviewers']
export type JobStatus = 'pending' | 'waiting' | 'running' | 'completed' | 'failed'

export interface JobProgress {
  phase?: string
  total?: number
  processed?: number
  percent?: number
  message?: string
}

export interface JobFormResult {
  formId: string
  formName: string
  childJobId: string
  status: JobStatus
  entries: number
  error?: string
}

export interface Job {
  type: JobType
  status: JobStatus
  cycleId: string
  createdBy: string
  routingLock?: string
  essayLock?: string
  scheduleRunId?: string
  scheduleStep?: number
  executionKey?: string
  dependencyOf?: string
  workerSettled?: boolean
  parentJobId?: Types.ObjectId
  formId?: string
  formName?: string
  payload: {
    uploadId?: string
    applicationId?: string
    labelId?: string
    currentStageId?: string
    scope?: 'limited' | 'all'
    routingInitialized?: boolean
    limit?: number
    excludeSubmissionIds?: string[]
    submissionIds?: string[]
    batchSize?: number
    batchIndex?: number
    batchCount?: number
    submissionConcurrency?: number
    dryRun?: boolean
    force?: boolean
    sessionLabelId?: string
    sessionName?: string
    location?: string
    nextSessionLabelId?: string
    nextSessionName?: string
    templateId?: string
    reminder?: { subject: string, bodyHtml: string, recipients: Array<{ submissionId: string, entryId: string, formId: string, digest: string }> }
    assignments?: Record<string, string>
    groupCounts?: Record<string, number>
    diagnostics?: string[]
    labelIds?: string[]
    action?: 'add' | 'remove'
  }
  result?: { entries?: number, forms?: JobFormResult[] } & Record<string, unknown>
  error?: string
  progress?: JobProgress
  attempts: number
  leaseExpiresAt?: Date
  startedAt?: Date
  completedAt?: Date
  createdAt?: Date
  updatedAt?: Date
}

const jobSchema = new Schema<Job>({
  type: { type: String, required: true, index: true },
  status: { type: String, required: true, default: 'pending', index: true },
  cycleId: { type: String, required: true, index: true },
  createdBy: { type: String, required: true },
  routingLock: { type: String, unique: true, sparse: true },
  essayLock: { type: String, unique: true, sparse: true },
  scheduleRunId: { type: String, index: true },
  scheduleStep: Number,
  executionKey: { type: String, unique: true, sparse: true },
  dependencyOf: { type: String, index: true },
  workerSettled: Boolean,
  parentJobId: { type: Schema.Types.ObjectId, ref: 'Job', index: true },
  formId: { type: String, index: true },
  formName: String,
  payload: { type: Schema.Types.Mixed, default: {} },
  result: { type: Schema.Types.Mixed, default: {} },
  error: String,
  progress: {
    phase: String,
    total: Number,
    processed: Number,
    percent: Number,
    message: String
  },
  attempts: { type: Number, default: 0 },
  leaseExpiresAt: Date,
  startedAt: Date,
  completedAt: Date
}, { timestamps: true })

jobSchema.index({ status: 1, type: 1, leaseExpiresAt: 1, createdAt: 1 })

export const JobModel: mongoose.Model<Job> = (mongoose.models.Job as mongoose.Model<Job>) || mongoose.model<Job>('Job', jobSchema)
