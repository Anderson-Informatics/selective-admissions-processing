import { examSeasonYear, HSPT_TAKEN_LABEL_NAME, labelIdByName, normalizeExamSchedulingConfig, resolveSessionDate } from '../examScheduling'
import { isWithdrawnSubmission } from '../submissionStatus'
import type { ReportContext, ReportDefinition, ReportReview, ReportSubmission } from './types'

export interface EhsCurrentHsReportConfig {
  applicationNamePattern: string
  /** Month (0-indexed) and day of the exam-season year; HSPT dates after this force an adjusted term of Fall. */
  midYearCutoffMonth: number
  midYearCutoffDay: number
  /** Canonical mappedFields key holding the requested admission term. */
  termField: string
  /** Adjusted-term value applied after the cutoff. */
  fallTermValue: string
  /** Review mappedData key whose value can mark a student HSPT-exempt. */
  hsptExemptField: string
  /** Case-insensitive regex matched against the exempt field's review value. */
  hsptExemptPattern: string
  /** Optional restriction to a named review stage for the exempt field. */
  hsptExemptStagePattern?: string
}

export const EHS_CURRENT_HS_REPORT_CONFIG: EhsCurrentHsReportConfig = {
  applicationNamePattern: 'current high school',
  midYearCutoffMonth: 11,
  midYearCutoffDay: 5,
  termField: 'AdmissionsTerm',
  fallTermValue: 'Fall',
  hsptExemptField: 'HSPT_Taken',
  hsptExemptPattern: '^\\s*exempt\\s*$'
}

const text = (value: unknown) => String(value ?? '').trim()

function isCompletedReview(review: ReportReview): boolean {
  return Boolean(review.completedAt) || /^(complete|completed)$/i.test(text(review.status))
}

export function isHsptExempt(reviews: ReportReview[], config: EhsCurrentHsReportConfig): boolean {
  let valuePattern: RegExp
  let stagePattern: RegExp | undefined
  try {
    valuePattern = new RegExp(config.hsptExemptPattern, 'i')
  } catch {
    valuePattern = /^\s*exempt\s*$/i
  }
  if (config.hsptExemptStagePattern) {
    try {
      stagePattern = new RegExp(config.hsptExemptStagePattern, 'i')
    } catch {
      stagePattern = undefined
    }
  }
  return reviews
    .filter(isCompletedReview)
    .filter(review => !stagePattern || stagePattern.test(text(review.stageName)))
    .some(review => valuePattern.test(text(review.mappedData?.[config.hsptExemptField])))
}

function sessionNameFor(submission: ReportSubmission, labelNames: Map<string, string>, sessionRegex: RegExp): string | undefined {
  for (const id of submission.labelIds || []) {
    const name = labelNames.get(id)
    if (name && sessionRegex.test(name)) return name
  }
  return undefined
}

export function currentSchool(mapped: Record<string, unknown>): string {
  const dpscd = /^(yes|true|y)\b/i.test(text(mapped.DPSCD))
  const candidates = dpscd
    ? ['DPSCDSchool', 'CurrentSchool', 'CurrentRecentSchool', 'OODSchool', 'OtherSchool']
    : ['OODSchool', 'OtherSchool', 'CurrentRecentSchool', 'CurrentSchool', 'DPSCDSchool']
  for (const field of candidates) {
    const value = text(mapped[field])
    if (value) return value
  }
  return ''
}

export function buildEhsCurrentHsAdmissionsRows(ctx: ReportContext, config: EhsCurrentHsReportConfig = EHS_CURRENT_HS_REPORT_CONFIG): Record<string, unknown>[] {
  const labelNames = new Map(ctx.labels.map(label => [label.externalId, label.name]))
  const takenLabelId = labelIdByName(ctx.labels, HSPT_TAKEN_LABEL_NAME)
  const examConfig = normalizeExamSchedulingConfig(ctx.cycle.examScheduling)
  let sessionRegex: RegExp
  try {
    sessionRegex = new RegExp(examConfig.sessionLabelPattern, 'i')
  } catch {
    sessionRegex = /^HSPT\s+[A-Z][a-z]{2}\s+\d{1,2}$/i
  }
  const seasonYear = examSeasonYear(ctx.cycle.year)
  const cutoff = seasonYear !== undefined
    ? new Date(seasonYear, config.midYearCutoffMonth, config.midYearCutoffDay)
    : undefined

  return ctx.submissions
    .filter(submission => !isWithdrawnSubmission(submission))
    .map((submission) => {
      const mapped = submission.mappedFields || {}
      const reviews = ctx.reviewsBySubmission.get(submission.submissionId) || []
      const exempt = isHsptExempt(reviews, config)
      const sessionName = sessionNameFor(submission, labelNames, sessionRegex)
      const sessionDate = sessionName ? resolveSessionDate(sessionName, ctx.now || new Date(), seasonYear) : null
      const requestedTerm = text(mapped[config.termField])
      const adjustedTerm = !exempt && sessionDate && cutoff && sessionDate.getTime() > cutoff.getTime()
        ? config.fallTermValue
        : requestedTerm
      const hsptTaken = exempt
        || Boolean(takenLabelId && submission.labelIds?.includes(takenLabelId))
        || Boolean(submission.hsptResultId)
      return {
        submissionId: submission.submissionId,
        submittableId: submission.submissionIdInt ?? '',
        name: text(mapped.FullName) || `${text(mapped.FirstName)} ${text(mapped.LastName)}`.trim(),
        dob: text(mapped.DOB),
        gradeEntering: text(mapped.GradeEntering),
        requestedTerm,
        adjustedTerm,
        currentSchool: currentSchool(mapped),
        hsptTaken: hsptTaken ? 'Y' : 'N',
        gpa: ctx.gpaRecords.get(submission.submissionId)?.resolvedCumulativeGpa ?? '',
        link: `https://dpscd.submittable.com/submissions/${submission.submissionId}`
      }
    })
}

export const ehsCurrentHsAdmissionsRoster: ReportDefinition = {
  key: 'ehs-current-hs-admissions-roster',
  name: 'Current HS Admissions Roster',
  description: 'Applicant roster for the Current High School exam application: admission term (with the post-cutoff Fall adjustment), HSPT status, resolved GPA, and a link to each application.',
  applicationNamePattern: EHS_CURRENT_HS_REPORT_CONFIG.applicationNamePattern,
  columns: [
    { key: 'submittableId', header: 'Submittable ID' },
    { key: 'name', header: 'Name' },
    { key: 'dob', header: 'DOB' },
    { key: 'gradeEntering', header: 'Grade Entering' },
    { key: 'requestedTerm', header: 'Admission Period (Requested)' },
    { key: 'adjustedTerm', header: 'Admission Period (Adjusted)' },
    { key: 'currentSchool', header: 'Current School' },
    { key: 'hsptTaken', header: 'HSPT Taken' },
    { key: 'gpa', header: 'GPA' },
    { key: 'link', header: 'Application' }
  ],
  buildRows: ctx => buildEhsCurrentHsAdmissionsRows(ctx)
}
