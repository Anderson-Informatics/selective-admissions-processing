import mongoose, { Schema } from 'mongoose'

export type GpaDocumentRunState = 'processing' | 'analyzed' | 'proposed' | 'accepted' | 'rejected' | 'needs_review' | 'stale' | 'error'
export type GpaDocumentAssessment = 'likely_incomplete' | 'appears_complete' | 'needs_review'

export interface DocumentAssessment {
  outcome: GpaDocumentAssessment
  reasons: string[]
  coverageYears: number
  requiredCoverageYears: number
}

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

export interface GpaCourseRow {
  name: string
  normalizedName: string
  schoolYear?: string
  term?: 'annual' | 'semester' | 'trimester' | 'quarter' | 'other'
  termLabel?: string
  gradeLevel?: number
  gradeRaw?: string
  gradeLetter?: string
  gradePoints?: number
  credits?: number
  weight?: number
  coreArea?: 'ela' | 'math' | 'science' | 'social' | null
  classification?: 'core' | 'noncore' | 'ambiguous' | 'excluded'
  includeCore: boolean
  includeTotal: boolean
  excludeReason?: string
  duplicate?: boolean
  /** Printed subject heading the row sits under (e.g. 'ELA' for a 'Reading' sub-row). */
  subject?: string
  /** Set on sub-score rows that rolled up into a subject term grade. */
  subscoreOf?: string
  /** True on synthetic rows representing a rolled-up subject term grade. */
  synthesized?: boolean
  fileId?: string
  page?: number
  corrected?: boolean
}

export interface GpaPrintedCandidate {
  label: string
  value: number
  scale?: number
  weighted?: boolean
  schoolYear?: string
  fileId?: string
  page?: number
}

export type GpaMethod = 'printed_cumulative' | 'reported_semester_gpas' | 'semester_course_grades' | 'full_course_calculation' | 'mixed_course_periods'

export interface GpaScopeResult {
  scope: 'core' | 'total'
  method?: GpaMethod
  value?: number | null
  numerator: number
  denominator: number
  coverageYears: number
  complete: boolean
}

export interface GpaDocumentRun {
  cycleId: string
  submissionId: string
  submissionIdInt?: number
  applicationId?: string
  state: GpaDocumentRunState
  assessment?: DocumentAssessment
  revision: number
  files: GpaDocumentFileRef[]
  issues: GpaDocumentIssue[]
  extraction?: {
    provider?: string
    model?: string
    studentName?: string
    schoolName?: string
    gradeLevel?: string
    documentType?: string
    legible?: boolean
    completedAt?: Date
  }
  printedGpas: GpaPrintedCandidate[]
  courses: GpaCourseRow[]
  results: GpaScopeResult[]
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

const courseSchema = new Schema<GpaCourseRow>({
  name: String,
  normalizedName: String,
  schoolYear: String,
  term: { type: String, enum: ['annual', 'semester', 'trimester', 'quarter', 'other'] },
  termLabel: String,
  gradeLevel: Number,
  gradeRaw: String,
  gradeLetter: String,
  gradePoints: Number,
  credits: Number,
  weight: Number,
  coreArea: { type: String, enum: ['ela', 'math', 'science', 'social', null] },
  classification: { type: String, enum: ['core', 'noncore', 'ambiguous', 'excluded'] },
  includeCore: Boolean,
  includeTotal: Boolean,
  excludeReason: String,
  duplicate: Boolean,
  subject: String,
  subscoreOf: String,
  synthesized: Boolean,
  fileId: String,
  page: Number,
  corrected: Boolean
}, { _id: false })

const gpaDocumentRunSchema = new Schema<GpaDocumentRun>({
  cycleId: { type: String, required: true, index: true },
  submissionId: { type: String, required: true },
  submissionIdInt: { type: Number, index: true, sparse: true },
  applicationId: String,
  state: { type: String, enum: ['processing', 'analyzed', 'proposed', 'accepted', 'rejected', 'needs_review', 'stale', 'error'], required: true, index: true },
  assessment: {
    outcome: { type: String, enum: ['likely_incomplete', 'appears_complete', 'needs_review'] },
    reasons: [String],
    coverageYears: Number,
    requiredCoverageYears: Number
  },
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
    gradeLevel: String,
    documentType: String,
    legible: Boolean,
    completedAt: Date,
    _id: false
  },
  printedGpas: [{
    label: String,
    value: Number,
    scale: Number,
    weighted: Boolean,
    schoolYear: String,
    fileId: String,
    page: Number,
    _id: false
  }],
  courses: [courseSchema],
  results: [{
    scope: { type: String, enum: ['core', 'total'] },
    method: String,
    value: Number,
    numerator: Number,
    denominator: Number,
    coverageYears: Number,
    complete: Boolean,
    _id: false
  }],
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

export const GpaDocumentRunModel: mongoose.Model<GpaDocumentRun> = (mongoose.models.GpaDocumentRun as mongoose.Model<GpaDocumentRun>) || mongoose.model<GpaDocumentRun>('GpaDocumentRun', gpaDocumentRunSchema)
