import mongoose, { Schema } from 'mongoose'

export type GpaDocumentRunState = 'processing' | 'analyzed' | 'proposed' | 'accepted' | 'rejected' | 'needs_review' | 'stale' | 'error'
export type GpaDocumentEstimatedStatus = 'ready_for_calculation' | 'incomplete' | 'document_errors'

export interface GpaDocumentIssue {
  code: string
  severity: 'blocking' | 'warning' | 'info'
  stage: string
  scope: 'core' | 'total' | 'both'
  retryable: boolean
  message: string
  fileId?: string
  createdAt?: Date
}

export interface GpaDocumentFileRef {
  entryId: string
  fileId: string
  formFieldId: string
  fileName: string
  fileType?: string
  fileSizeBytes?: number
  sha256?: string
}

export interface GpaDocumentYearCheck {
  fileId: string
  fileName: string
  schoolYear: string
  gradesPresent: boolean
  nameMatch: boolean
  schoolPresent: boolean
  annualGradesAvailable: number
  coverage: number
  targetCoverage: number
}

export interface GpaDocumentYearSummary {
  schoolYear: string
  fileNames: string[]
  gradesPresent: boolean
  nameMatch: boolean
  schoolPresent: boolean
  annualGradesAvailable: number
  coverage: number
  targetCoverage: number
}

export interface GpaDocumentCompletion {
  studentName?: string
  filesProcessed: number
  totalYearsAvailable: number
  requiredTotalYears: number
  totalAnnualGradesAvailable: number
  estimatedStatus: GpaDocumentEstimatedStatus
  missingSchoolYears: string[]
  partialSchoolYears: string[]
  reasons: string[]
  yearChecks: GpaDocumentYearCheck[]
  yearSummaries: GpaDocumentYearSummary[]
}

export interface GpaDocumentRun {
  cycleId: string
  submissionId: string
  submissionIdInt?: number
  applicationId?: string
  state: GpaDocumentRunState
  completion?: GpaDocumentCompletion
  revision: number
  files: GpaDocumentFileRef[]
  issues: GpaDocumentIssue[]
  extraction?: {
    provider?: string
    model?: string
    studentName?: string
    schoolName?: string
    legible?: boolean
    completedAt?: Date
  }
  decisions: {
    action: 'accept' | 'reject' | 'correct' | 'retry' | 'note'
    actor: string
    rationale?: string
    at: Date
  }[]
  policyVersion?: string
  jobId?: string
  attempts: number
  createdAt?: Date
  updatedAt?: Date
}

const issueSchema = new Schema<GpaDocumentIssue>({
  code: { type: String, required: true },
  severity: { type: String, enum: ['blocking', 'warning', 'info'], required: true },
  stage: String,
  scope: { type: String, enum: ['core', 'total', 'both'], default: 'both' },
  retryable: { type: Boolean, default: false },
  message: String,
  fileId: String,
  createdAt: { type: Date, default: () => new Date() }
}, { _id: false })

const yearCheckSchema = new Schema<GpaDocumentYearCheck>({
  fileId: String,
  fileName: String,
  schoolYear: String,
  gradesPresent: Boolean,
  nameMatch: Boolean,
  schoolPresent: Boolean,
  annualGradesAvailable: Number,
  coverage: Number,
  targetCoverage: Number
}, { _id: false })

const yearSummarySchema = new Schema<GpaDocumentYearSummary>({
  schoolYear: String,
  fileNames: [String],
  gradesPresent: Boolean,
  nameMatch: Boolean,
  schoolPresent: Boolean,
  annualGradesAvailable: Number,
  coverage: Number,
  targetCoverage: Number
}, { _id: false })

const completionSchema = new Schema<GpaDocumentCompletion>({
  studentName: String,
  filesProcessed: { type: Number, default: 0 },
  totalYearsAvailable: { type: Number, default: 0 },
  requiredTotalYears: { type: Number, default: 1.5 },
  totalAnnualGradesAvailable: { type: Number, default: 0 },
  estimatedStatus: { type: String, enum: ['ready_for_calculation', 'incomplete', 'document_errors'], required: true },
  missingSchoolYears: [String],
  partialSchoolYears: [String],
  reasons: [String],
  yearChecks: [yearCheckSchema],
  yearSummaries: [yearSummarySchema]
}, { _id: false })

const gpaDocumentRunSchema = new Schema<GpaDocumentRun>({
  cycleId: { type: String, required: true, index: true },
  submissionId: { type: String, required: true },
  submissionIdInt: { type: Number, index: true, sparse: true },
  applicationId: String,
  state: { type: String, enum: ['processing', 'analyzed', 'proposed', 'accepted', 'rejected', 'needs_review', 'stale', 'error'], required: true, index: true },
  completion: completionSchema,
  revision: { type: Number, default: 1 },
  files: [{
    entryId: String,
    fileId: String,
    formFieldId: String,
    fileName: String,
    fileType: String,
    fileSizeBytes: Number,
    sha256: String,
    _id: false
  }],
  issues: [issueSchema],
  extraction: {
    provider: String,
    model: String,
    studentName: String,
    schoolName: String,
    legible: Boolean,
    completedAt: Date,
    _id: false
  },
  decisions: [{
    action: { type: String, enum: ['accept', 'reject', 'correct', 'retry', 'note'] },
    actor: String,
    rationale: String,
    at: { type: Date, default: () => new Date() },
    _id: false
  }],
  policyVersion: String,
  jobId: String,
  attempts: { type: Number, default: 0 }
}, { timestamps: true })

gpaDocumentRunSchema.index({ cycleId: 1, submissionId: 1, revision: -1 })
gpaDocumentRunSchema.index({ cycleId: 1, state: 1 })
gpaDocumentRunSchema.index({ 'cycleId': 1, 'completion.estimatedStatus': 1 })

export const GpaDocumentRunModel: mongoose.Model<GpaDocumentRun> = (mongoose.models.GpaDocumentRun as mongoose.Model<GpaDocumentRun>) || mongoose.model<GpaDocumentRun>('GpaDocumentRun', gpaDocumentRunSchema)
