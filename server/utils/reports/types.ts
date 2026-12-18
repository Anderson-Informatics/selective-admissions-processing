import type { ScoreRecord } from '../../models/ScoreRecord'
import type { LabelInfo } from '../examScheduling'

export interface ReportSubmission {
  submissionId: string
  submissionIdInt?: number
  applicationId: string
  status?: string
  labelIds?: string[]
  hsptResultId?: string
  currentStageName?: string
  mappedFields?: Record<string, unknown>
}

export interface ReportReview {
  submissionId: string
  stageName?: string
  status?: string
  completedAt?: Date | string
  mappedData?: Record<string, unknown>
}

export interface ReportGpaRecord {
  resolvedCumulativeGpa?: number | null
  resolvedSource?: string | null
}

export interface ReportCycleInfo {
  year?: string
  name?: string
  examScheduling?: Record<string, unknown> | null
}

export interface ReportContext {
  submissions: ReportSubmission[]
  gpaRecords: Map<string, ReportGpaRecord>
  reviewsBySubmission: Map<string, ReportReview[]>
  labels: LabelInfo[]
  cycle: ReportCycleInfo
  scoreRecords?: ScoreRecord[]
  now?: Date
}

export interface ReportColumn {
  key: string
  header: string
}

export interface ReportDefinition {
  key: string
  name: string
  description: string
  /** Regex source matched case-insensitively against Application.name. */
  applicationNamePattern: string
  /** Only expose the report when persisted score records exist for the application. */
  requiresScoreRecords?: boolean
  /** Only expose the report when persisted score records use the decision pathway. */
  decisionPathwayOnly?: boolean
  columns: ReportColumn[]
  buildRows(ctx: ReportContext): Record<string, unknown>[]
}
