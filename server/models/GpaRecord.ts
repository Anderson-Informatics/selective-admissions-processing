import mongoose, { Schema } from 'mongoose'

export interface DpscdSnapshot {
  cumulativeGpa?: number
  quartersAvailable?: number
  gpaStatus?: string
  quartersByGrade?: Record<string, number>
}

export interface DpscdGpa {
  snapshots?: { r1?: DpscdSnapshot, all?: DpscdSnapshot }
  selectedSnapshot?: 'r1' | 'all'
  selectionIssue?: string
  selectedRound?: string
  /** 'dpscd_api' (JSON ingestion) or 'hs_upload' (SIS CSV export). */
  importSource?: 'dpscd_api' | 'hs_upload'
  studentNumber?: number
  studentName?: string
  dob?: Date
  schoolNumber?: number
  schoolName?: string
  gradeLevel?: number
  /** Submission's mapped GradeEntering value (hs_upload). */
  gradeEntering?: number
  /** Simple_GPA_89 from the SIS export (hs_upload). */
  gpa89?: number
  /** Overall_GPA_HS from the SIS export (hs_upload). */
  overallHsGpa?: number
  /** Source CSV file name (hs_upload). */
  sourceFile?: string
  minimumEntryDate?: Date
  latestExitDate?: Date
  quartersAvailable?: number
  cumulativeGpa?: number
  gpaStatus?: string
  importJobId?: string
  importedAt?: Date
  extra?: Record<string, unknown>
}

export interface OptInGpaEntry {
  studentName: string
  firstName: string
  lastName: string
  dob?: Date
  enrolledMinTerms?: 'yes' | 'no' | ''
  enrolledMinTermsFlag?: boolean
  termsEnrolled?: number
  cumulativeGpa?: number
  schoolName: string
  schoolKey?: string
  sourceFile: string
  uploadId?: string
  importedAt?: Date
}

export interface OptInGpa extends OptInGpaEntry {
  entries?: OptInGpaEntry[]
  schoolNames?: string[]
  multipleSchools?: boolean
}

export interface GpaRecord {
  cycleId: string
  submissionId: string
  submissionIdInt?: number
  dpscd?: DpscdGpa
  optIn?: OptInGpa
  resolvedCumulativeGpa?: number | null
  resolvedSource?: 'recording' | 'dpscd' | 'optIn' | 'partial' | null
  gpaMultiplier?: number | null
  gpaBonusEligible?: boolean
  gpaBonus?: number | null
  gpaScore?: number | null
  createdAt?: Date
  updatedAt?: Date
}

const snapshotSchema = new Schema<DpscdSnapshot>({
  cumulativeGpa: Number,
  quartersAvailable: Number,
  gpaStatus: String,
  quartersByGrade: { type: Schema.Types.Mixed }
}, { _id: false })

const optInEntrySchema = new Schema<OptInGpaEntry>({
  studentName: String,
  firstName: String,
  lastName: String,
  dob: Date,
  enrolledMinTerms: String,
  enrolledMinTermsFlag: Boolean,
  termsEnrolled: Number,
  cumulativeGpa: Number,
  schoolName: String,
  schoolKey: String,
  sourceFile: String,
  uploadId: String,
  importedAt: Date
}, { _id: false })

const gpaRecordSchema = new Schema<GpaRecord>({
  cycleId: { type: String, required: true, index: true },
  submissionId: { type: String, required: true },
  submissionIdInt: { type: Number, index: true, sparse: true },
  dpscd: {
    snapshots: { r1: snapshotSchema, all: snapshotSchema },
    selectedSnapshot: String,
    selectionIssue: String,
    selectedRound: String,
    importSource: String,
    studentNumber: Number,
    studentName: String,
    dob: Date,
    schoolNumber: Number,
    schoolName: String,
    gradeLevel: Number,
    gradeEntering: Number,
    gpa89: Number,
    overallHsGpa: Number,
    sourceFile: String,
    minimumEntryDate: Date,
    latestExitDate: Date,
    quartersAvailable: Number,
    cumulativeGpa: Number,
    gpaStatus: String,
    importJobId: String,
    importedAt: Date,
    extra: { type: Schema.Types.Mixed }
  },
  optIn: {
    studentName: String,
    firstName: String,
    lastName: String,
    dob: Date,
    enrolledMinTerms: String,
    enrolledMinTermsFlag: Boolean,
    termsEnrolled: Number,
    cumulativeGpa: Number,
    schoolName: String,
    schoolKey: String,
    sourceFile: String,
    uploadId: String,
    importedAt: Date,
    entries: [optInEntrySchema],
    schoolNames: [String],
    multipleSchools: Boolean
  },
  resolvedCumulativeGpa: Number,
  resolvedSource: String,
  gpaMultiplier: { type: Number, default: null },
  gpaBonusEligible: Boolean,
  gpaBonus: { type: Number, default: null },
  gpaScore: { type: Number, default: null }
}, { timestamps: true })

gpaRecordSchema.index({ cycleId: 1, submissionId: 1 }, { unique: true })

export const GpaRecordModel: mongoose.Model<GpaRecord> = (mongoose.models.GpaRecord as mongoose.Model<GpaRecord>) || mongoose.model<GpaRecord>('GpaRecord', gpaRecordSchema)
