import type { DocumentExtraction } from './gpaDocumentExtraction'
import type { GpaDocumentCompletion, GpaDocumentIssue, GpaDocumentYearCheck, GpaDocumentYearSummary } from '../models/GpaDocumentRun'
import { expectedSchoolYearRules, normalizeSchoolYear, type GpaDocumentsPolicy } from './gpaDocumentPolicy'

// ---------------------------------------------------------------------------
// Deterministic GPA-document completeness assessment — pure functions, no I/O.
// AI output is evidence only. Identity checks, coverage intervals, percentages,
// missing-year rows, and the final readiness status are computed here.
// ---------------------------------------------------------------------------

export interface ApplicantIdentity {
  firstName?: string
  lastName?: string
  fullName?: string
}

export interface CompletenessInput {
  extractions: { fileId: string, fileName: string, extraction: DocumentExtraction }[]
  applicant: ApplicantIdentity
  policy: GpaDocumentsPolicy
  issues?: GpaDocumentIssue[]
}

export interface CompletenessOutput {
  completion: GpaDocumentCompletion
  issues: GpaDocumentIssue[]
}

interface CoverageInterval { start: number, end: number }

function normalizePersonName(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ')
}

/** Compares a document's student name to the applicant. Handles First Last, Last First M, and middle names/initials. */
export function matchStudentName(documentName: string | undefined, applicant: ApplicantIdentity): 'match' | 'ambiguous' | 'mismatch' | 'missing' {
  const doc = normalizePersonName(documentName)
  if (!doc) return 'missing'
  const rawFullName = String(applicant.fullName || '').trim()
  const full = normalizePersonName(rawFullName) || `${normalizePersonName(applicant.firstName)} ${normalizePersonName(applicant.lastName)}`.trim()
  const explicitFirst = normalizePersonName(applicant.firstName)
  const explicitLast = normalizePersonName(applicant.lastName)
  const commaName = rawFullName.includes(',') ? rawFullName.split(',', 2).map(normalizePersonName) : []
  const first = explicitFirst || commaName[1]?.split(' ')[0] || full.split(' ')[0] || ''
  const last = explicitLast || commaName[0] || full.split(' ').at(-1) || ''
  if (!full) return 'missing'
  const docParts = doc.split(' ')
  const lastParts = last.split(' ').filter(Boolean)
  const firstPart = first.split(' ')[0] || ''
  const hasLast = lastParts.length > 0 && lastParts.every(part => docParts.includes(part))
  const hasFirst = Boolean(firstPart && (docParts.includes(firstPart) || docParts.includes(firstPart[0]!)))
  if (hasFirst && hasLast) return 'match'
  if (hasLast) return 'ambiguous'
  return 'mismatch'
}

function documentNameKey(documentName: string, applicant: ApplicantIdentity): string {
  const normalized = normalizePersonName(documentName)
  const parts = normalized.split(' ').filter(Boolean)
  if (!parts.length) return ''
  if (matchStudentName(documentName, applicant) === 'match') {
    const applicantFirst = normalizePersonName(applicant.firstName) || normalizePersonName(applicant.fullName).split(' ')[0] || ''
    const applicantLast = normalizePersonName(applicant.lastName) || normalizePersonName(applicant.fullName).split(' ').at(-1) || ''
    return `${applicantLast}|${applicantFirst[0] || ''}`
  }
  if (parts.length >= 3 && parts[parts.length - 1]!.length === 1) return `${parts[0]}|${parts[1]![0]}`
  return `${parts[parts.length - 1]}|${parts[0]![0]}`
}

function issue(code: string, stage: string, message: string, opts: Partial<GpaDocumentIssue> = {}): GpaDocumentIssue {
  return { code, severity: 'blocking', stage, scope: 'both', retryable: false, message, ...opts }
}

function clamp01(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.min(1, Math.max(0, n))
}

function normalizeIntervals(periods: { start?: number, end?: number }[] | undefined, fallbackCoverage: number): CoverageInterval[] {
  const intervals = (periods || [])
    .map(period => ({ start: clamp01(period.start), end: clamp01(period.end) }))
    .filter(period => period.end > period.start)
  if (intervals.length) return intervals
  const coverage = clamp01(fallbackCoverage)
  return coverage > 0 ? [{ start: 0, end: coverage }] : []
}

function mergedCoverage(intervals: CoverageInterval[]): number {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)
  let covered = 0
  let current: CoverageInterval | undefined
  for (const interval of sorted) {
    if (!current || interval.start > current.end) {
      if (current) covered += current.end - current.start
      current = { ...interval }
    } else if (interval.end > current.end) {
      current.end = interval.end
    }
  }
  if (current) covered += current.end - current.start
  return Math.min(1, Math.round(covered * 1000) / 1000)
}

function percentage(part: number, whole: number): number {
  if (!whole) return 0
  return Math.round(Math.min(1, Math.max(0, part / whole)) * 1000) / 10
}

export function assessGpaDocumentCompleteness(input: CompletenessInput): CompletenessOutput {
  const issues: GpaDocumentIssue[] = []
  const rules = expectedSchoolYearRules(input.policy)
  const yearChecks: GpaDocumentYearCheck[] = []
  const checksByYear = new Map<string, GpaDocumentYearCheck[]>()
  const applicantKnown = Boolean(normalizePersonName(input.applicant.fullName) || (normalizePersonName(input.applicant.firstName) && normalizePersonName(input.applicant.lastName)))
  if (!applicantKnown) {
    issues.push(issue('APPLICANT_NAME_UNKNOWN', 'identity', 'Applicant identity is unavailable for comparison'))
  }

  const documentNames = new Map<string, string>()
  const allYearIntervals = new Map<string, CoverageInterval[]>()
  for (const { fileId, fileName, extraction } of input.extractions) {
    const extractedYears = new Map<string, { coverage: number, intervals: CoverageInterval[] }>()
    for (const row of extraction.schoolYears || []) {
      const schoolYear = normalizeSchoolYear(row.schoolYear)
      if (!schoolYear) continue
      const intervals = normalizeIntervals(row.periods, row.coverage)
      const existing = extractedYears.get(schoolYear)
      extractedYears.set(schoolYear, {
        intervals: [...(existing?.intervals || []), ...intervals],
        coverage: mergedCoverage([...(existing?.intervals || []), ...intervals])
      })
      allYearIntervals.set(schoolYear, [...(allYearIntervals.get(schoolYear) || []), ...intervals])
    }

    const printedName = extraction.studentName?.trim() || undefined
    const nameCheck = matchStudentName(printedName, input.applicant)
    if (printedName) documentNames.set(documentNameKey(printedName, input.applicant), printedName)
    const schoolPresent = Boolean(extraction.schoolName?.trim())

    if (extraction.legible === false) {
      issues.push(issue('DOCUMENT_ILLEGIBLE', 'extraction', `Document is illegible or unreadable (${fileName})`, { fileId }))
    }
    if (!printedName) {
      issues.push(issue('NAME_MISSING', 'identity', `No student name was visible on ${fileName}`, { fileId }))
    } else if (nameCheck === 'mismatch') {
      issues.push(issue('NAME_MISMATCH', 'identity', `Student name on ${fileName} does not match the applicant`, { fileId }))
    } else if (nameCheck === 'ambiguous' || (nameCheck === 'missing' && applicantKnown)) {
      issues.push(issue('NAME_AMBIGUOUS', 'identity', `Student name on ${fileName} cannot be confidently matched to the applicant`, { fileId }))
    }
    if (!schoolPresent) {
      issues.push(issue('SCHOOL_NAME_MISSING', 'identity', `No school name was visible on ${fileName}`, { fileId }))
    }

    for (const rule of rules) {
      const coverage = extractedYears.get(rule.schoolYear)?.coverage || 0
      const check = {
        fileId,
        fileName,
        schoolYear: rule.schoolYear,
        gradesPresent: coverage > 0,
        nameMatch: nameCheck === 'match',
        schoolPresent,
        annualGradesAvailable: percentage(coverage, 1),
        coverage,
        targetCoverage: rule.targetCoverage
      }
      yearChecks.push(check)
      checksByYear.set(rule.schoolYear, [...(checksByYear.get(rule.schoolYear) || []), check])
    }
  }

  if (documentNames.size > 1) {
    issues.push(issue('MULTIPLE_STUDENT_NAMES', 'identity', 'The processed files show more than one student name'))
  }

  const totals = new Map<string, number>()
  for (const rule of rules) {
    totals.set(rule.schoolYear, mergedCoverage(allYearIntervals.get(rule.schoolYear) || []))
  }

  const yearSummaries: GpaDocumentYearSummary[] = rules.map((rule) => {
    const coverage = totals.get(rule.schoolYear) || 0
    const contributing = (checksByYear.get(rule.schoolYear) || []).filter(check => check.gradesPresent)
    return {
      schoolYear: rule.schoolYear,
      fileNames: [...new Set(contributing.map(check => check.fileName))],
      gradesPresent: contributing.length > 0,
      nameMatch: contributing.length > 0 && contributing.every(check => check.nameMatch),
      schoolPresent: contributing.length > 0 && contributing.every(check => check.schoolPresent),
      annualGradesAvailable: percentage(coverage, 1),
      coverage,
      targetCoverage: rule.targetCoverage
    }
  })

  const missingSchoolYears = rules.filter(rule => (totals.get(rule.schoolYear) || 0) <= 0).map(rule => rule.schoolYear)
  const partialSchoolYears = rules.filter((rule) => {
    const available = totals.get(rule.schoolYear) || 0
    return available > 0 && available < rule.targetCoverage
  }).map(rule => rule.schoolYear)
  const totalYearsAvailable = rules.reduce((sum, rule) => sum + Math.min(totals.get(rule.schoolYear) || 0, rule.targetCoverage), 0)
  const totalAnnualGradesAvailable = percentage(totalYearsAvailable, input.policy.requiredTotalYears)

  const hasDocumentErrors = (input.issues || []).some(item => item.severity === 'blocking' || item.retryable) || issues.length > 0
  const reasons = [...new Set([
    ...(input.issues || []).map(item => item.code),
    ...issues.map(item => item.code),
    ...missingSchoolYears.map(() => 'SCHOOL_YEAR_MISSING'),
    ...partialSchoolYears.map(() => 'SCHOOL_YEAR_PARTIAL'),
    ...(totalYearsAvailable < input.policy.requiredTotalYears ? ['TOTAL_COVERAGE_INSUFFICIENT'] : [])
  ])]
  const estimatedStatus = hasDocumentErrors
    ? 'document_errors'
    : totalYearsAvailable >= input.policy.requiredTotalYears
      ? 'ready_for_calculation'
      : 'incomplete'

  return {
    issues,
    completion: {
      studentName: [...documentNames.values()][0],
      filesProcessed: input.extractions.length,
      totalYearsAvailable: Math.round(totalYearsAvailable * 1000) / 1000,
      requiredTotalYears: input.policy.requiredTotalYears,
      totalAnnualGradesAvailable,
      estimatedStatus,
      missingSchoolYears,
      partialSchoolYears,
      reasons,
      yearChecks,
      yearSummaries
    }
  }
}
