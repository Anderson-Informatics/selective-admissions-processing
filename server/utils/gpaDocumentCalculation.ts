import type { DocumentExtraction } from './gpaDocumentExtraction'
import type { GpaCourseRow, GpaDocumentIssue, GpaPrintedCandidate, GpaScopeResult } from '../models/GpaDocumentRun'
import { classifyCourseName, gradePointsFor, inferGradeLevelFromName, inferTermFromLabel, normalizeCourseName, normalizeSchoolYear, partialFilesMultiplier, type CoreArea, type GpaDocumentsPolicy } from './gpaDocumentPolicy'

// ---------------------------------------------------------------------------
// Deterministic GPA document math — pure functions, no I/O.
// Extraction output is evidence; every grade conversion, classification,
// coverage and GPA number is computed here and nowhere else.
// ---------------------------------------------------------------------------

export const TERM_WEIGHTS: Record<NonNullable<GpaCourseRow['term']>, number> = {
  annual: 1,
  semester: 0.5,
  trimester: 1 / 3,
  quarter: 0.25,
  other: 0
}

export interface ApplicantIdentity {
  firstName?: string
  lastName?: string
  fullName?: string
}

function normalizePersonName(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ')
}

/** Compares a document's student name to the applicant. 'ambiguous' never auto-accepts. */
export function matchStudentName(documentName: string | undefined, applicant: ApplicantIdentity): 'match' | 'ambiguous' | 'mismatch' | 'missing' {
  const doc = normalizePersonName(documentName)
  if (!doc) return 'missing'
  const full = normalizePersonName(applicant.fullName) || `${normalizePersonName(applicant.firstName)} ${normalizePersonName(applicant.lastName)}`.trim()
  const first = normalizePersonName(applicant.firstName)
  const last = normalizePersonName(applicant.lastName)
  if (!full) return 'missing'
  const docParts = doc.split(' ')
  const applicantParts = full.split(' ')
  const docFirst = docParts[0], docLast = docParts[docParts.length - 1]
  const appFirst = applicantParts[0], appLast = applicantParts[applicantParts.length - 1]
  const forward = docFirst === appFirst && docLast === appLast
  const reversed = docFirst === appLast && docLast === appFirst
  const explicit = `${last} ${first}`.trim()
  const reversedExplicit = docParts.join(' ') === [last, first].filter(Boolean).join(' ') || doc === [last, first].filter(Boolean).join(' ')
  if ((forward || reversed || reversedExplicit) && first && last) return 'match'
  if (first && last && doc.includes(last) && doc.includes(first)) return 'match'
  if (last && doc.includes(last)) return 'ambiguous'
  if (explicit && doc === explicit) return 'match'
  return 'mismatch'
}

/** Parses a document-level grade-level string ('6', '6th Grade') to a number. */
function parseDocGradeLevel(value: unknown): number | undefined {
  const match = String(value ?? '').match(/\b(\d{1,2})\b/)
  if (!match) return undefined
  const n = Number(match[1])
  return n >= 1 && n <= 12 ? n : undefined
}

const LETTER_RE = /^([a-f])\s*([+-]?)$/i
const NUMBER_RE = /^\d+(\.\d+)?$/

function courseGrade(row: { gradeLetter?: string, gradeRaw?: string }, policy: GpaDocumentsPolicy): { letter?: string, modifier?: string, points?: number, issue?: string } {
  const candidates = [row.gradeLetter, row.gradeRaw]
  for (const candidate of candidates) {
    const value = String(candidate ?? '').trim()
    const match = LETTER_RE.exec(value)
    if (match) {
      if (match[2] && !policy.plusMinusEnabled) return { issue: 'scale' } // +/- scale requires review unless enabled
      return { letter: match[1]!.toLowerCase(), modifier: match[2] || undefined }
    }
    if (NUMBER_RE.test(value) && policy.numericGradePoints[value] != null) {
      return { points: policy.numericGradePoints[value] } // standards-based numeric mark (e.g. 1–4 scale)
    }
  }
  const raw = String(row.gradeRaw ?? '').trim()
  if (!raw) return { issue: 'missing' }
  if (/^\d+(\.\d+)?%?$/.test(raw)) return { issue: 'percentage' }
  return { issue: 'unrecognized' }
}

export interface CalculationInput {
  extractions: { fileId: string, extraction: DocumentExtraction }[]
  applicant: ApplicantIdentity
  roundKey?: string
  policy: GpaDocumentsPolicy
}

export interface CalculationOutput {
  courses: GpaCourseRow[]
  printedGpas: GpaPrintedCandidate[]
  results: GpaScopeResult[]
  issues: GpaDocumentIssue[]
  identity: { studentName?: string, schoolName?: string, gradeLevel?: string, documentType?: string, legible?: boolean }
  nameCheck: 'match' | 'ambiguous' | 'mismatch' | 'missing'
}

function issue(code: string, severity: GpaDocumentIssue['severity'], stage: string, message: string, opts: Partial<GpaDocumentIssue> = {}): GpaDocumentIssue {
  return { code, severity, stage, message, scope: 'both', retryable: false, ...opts }
}

export function calculateGpaDocument(input: CalculationInput): CalculationOutput {
  const issues: GpaDocumentIssue[] = []
  const printedGpas: GpaPrintedCandidate[] = []
  const courses: GpaCourseRow[] = []

  // Identity + document-level checks
  let studentName: string | undefined, schoolName: string | undefined, gradeLevel: string | undefined
  const documentTypes = new Set<string>()
  let anyIllegible = false
  for (const { fileId, extraction } of input.extractions) {
    studentName ||= extraction.studentName || undefined
    schoolName ||= extraction.schoolName || undefined
    gradeLevel ||= extraction.gradeLevel || undefined
    documentTypes.add(extraction.documentType)
    if (!extraction.legible) {
      anyIllegible = true
      issues.push(issue('DOCUMENT_ILLEGIBLE', 'blocking', 'extraction', `A document was reported illegible (file ${fileId})`, { fileId }))
    }
    if (extraction.documentType === 'progress_report') {
      issues.push(issue('PROGRESS_REPORT', 'blocking', 'extraction', `Document is a progress report, which is not acceptable grade evidence (file ${fileId})`, { fileId }))
    }
    for (const g of extraction.printedGpas) {
      printedGpas.push({ label: g.label, value: g.value, scale: g.scale ?? undefined, weighted: g.weighted ?? undefined, schoolYear: normalizeSchoolYear(g.schoolYear ?? extraction.schoolYear), fileId, page: g.page ?? undefined })
    }
  }

  // Multi-page documents split across uploads: a headerless page's extraction has
  // no year/level. When every document-level value agrees, rows anywhere may fall
  // back to it; conflicting values mean distinct documents and no safe fallback.
  const docYears = new Set(input.extractions.map(e => normalizeSchoolYear(e.extraction.schoolYear)).filter((y): y is string => !!y))
  const sharedSchoolYear = docYears.size === 1 ? [...docYears][0] : undefined
  const docLevels = new Set(input.extractions.map(e => parseDocGradeLevel(e.extraction.gradeLevel)).filter((g): g is number => g != null))
  const sharedGradeLevel = docLevels.size === 1 ? [...docLevels][0] : undefined

  const nameCheck = matchStudentName(studentName, input.applicant)
  if (nameCheck === 'missing') issues.push(issue('NAME_MISSING', 'blocking', 'identity', 'No student name was visible on the documents'))
  if (nameCheck === 'ambiguous') issues.push(issue('NAME_AMBIGUOUS', 'blocking', 'identity', `Document name "${studentName}" only partially matches the applicant`))
  if (nameCheck === 'mismatch') issues.push(issue('NAME_MISMATCH', 'blocking', 'identity', `Document name "${studentName}" does not match the applicant`))
  if (!schoolName) issues.push(issue('SCHOOL_NAME_MISSING', 'blocking', 'identity', 'No school name was visible on the documents'))
  if (!gradeLevel) issues.push(issue('GRADE_LEVEL_MISSING', 'blocking', 'identity', 'No grade level was visible on the documents'))

  // Course rows → typed rows with classification, letter, weight
  const ambiguousCourses: GpaCourseRow[] = []
  for (const { fileId, extraction } of input.extractions) {
    for (const row of extraction.courses) {
      const normalizedName = normalizeCourseName(row.name)
      const course: GpaCourseRow = {
        name: row.name,
        normalizedName,
        subject: row.subject || undefined,
        schoolYear: normalizeSchoolYear(row.schoolYear ?? extraction.schoolYear) ?? sharedSchoolYear,
        term: (row.term && row.term !== 'other' ? row.term : inferTermFromLabel(row.termLabel)) || row.term || 'other',
        termLabel: row.termLabel || undefined,
        gradeLevel: row.gradeLevel ?? parseDocGradeLevel(extraction.gradeLevel) ?? sharedGradeLevel ?? inferGradeLevelFromName(row.name, input.policy.gradeLevelStems, input.policy.gradeLevelDenyStems),
        gradeRaw: row.gradeRaw || undefined,
        gradeLetter: row.gradeLetter || undefined,
        credits: row.credits ?? undefined,
        fileId,
        page: row.page ?? undefined,
        includeCore: false,
        includeTotal: false
      }
      const mapped = classifyCourseName(normalizedName, input.policy.coreCourseMap)
      if (mapped === 'ambiguous') {
        course.classification = 'ambiguous'
      } else if (mapped === 'noncore') {
        course.classification = 'noncore'
        course.excludeReason = 'Non-core subject'
      } else if (mapped === 'excluded') {
        course.classification = 'excluded'
        course.excludeReason = 'Non-academic mark'
      } else {
        course.coreArea = mapped
        course.classification = 'core'
      }
      // Generic labels ("Academic", "Course Marks") never map — but the section
      // heading does. Fall back to the subject's class before calling it ambiguous.
      if (course.classification === 'ambiguous' && course.subject) {
        const subjectArea = classifyCourseName(normalizeCourseName(course.subject), input.policy.coreCourseMap)
        if (subjectArea !== 'ambiguous') {
          if (subjectArea === 'noncore' || subjectArea === 'excluded') {
            course.classification = subjectArea
            course.excludeReason = subjectArea === 'noncore' ? 'Non-core subject' : 'Non-academic mark'
          } else {
            course.coreArea = subjectArea
            course.classification = 'core'
          }
        }
      }
      const { letter, modifier, points, issue: letterIssue } = courseGrade(row, input.policy)
      if (letter) {
        course.gradeLetter = `${letter.toUpperCase()}${modifier || ''}`
        course.gradePoints = gradePointsFor(letter, modifier, input.policy)
      } else if (points != null) {
        course.gradePoints = points
      } else {
        const severity = letterIssue === 'missing' ? 'info' : letterIssue === 'scale' || letterIssue === 'percentage' ? 'warning' : 'blocking'
        const code = letterIssue === 'missing' ? 'GRADE_MISSING' : letterIssue === 'percentage' ? 'GRADE_PERCENTAGE' : letterIssue === 'scale' ? 'GRADE_PLUS_MINUS' : 'GRADE_UNRECOGNIZED'
        issues.push(issue(code, severity, 'grades', `Course "${row.name}" has a ${letterIssue} grade ("${row.gradeRaw ?? row.gradeLetter ?? ''}") requiring review`, { fileId, scope: 'both' }))
        course.excludeReason ||= `Grade requires review (${letterIssue})`
      }
      const termWeight = TERM_WEIGHTS[course.term || 'other']
      if (!termWeight) {
        issues.push(issue('TERM_UNKNOWN', 'warning', 'coverage', `Course "${row.name}" has an unknown term type`, { fileId }))
      }
      course.weight = (typeof row.credits === 'number' && row.credits > 0 ? row.credits : 1) * termWeight
      if (course.classification === 'core' && course.gradePoints != null) course.includeCore = true
      if ((course.classification === 'core' || course.classification === 'noncore') && course.gradePoints != null) course.includeTotal = true
      if (course.classification === 'ambiguous') {
        course.excludeReason = 'Unmapped course'
        ambiguousCourses.push(course) // issue deferred: sub-rows that roll up are classified by their subject
      }
      courses.push(course)
    }
  }

  // Dedupe identical course+period rows; conflicting grades flag review.
  const seen = new Map<string, GpaCourseRow>()
  for (const course of courses) {
    const key = `${course.normalizedName}|${normalizeCourseName(course.subject)}|${course.schoolYear}|${course.term}|${course.termLabel}|${course.gradeLevel}`
    const existing = seen.get(key)
    if (!existing) {
      seen.set(key, course)
      continue
    }
    course.duplicate = true
    course.includeCore = false
    course.includeTotal = false
    course.excludeReason = 'Duplicate course-period row'
    if (existing.gradeLetter && course.gradeLetter && existing.gradeLetter !== course.gradeLetter) {
      issues.push(issue('DUPLICATE_CONFLICT', 'blocking', 'dedupe', `Conflicting grades for "${course.name}" (${course.schoolYear} ${course.termLabel || course.term})`))
    }
  }

  // Sub-score rollup: when a subject has several graded sub-category rows in
  // one period (ELA → Reading/Writing/Language), they average into a single
  // subject term grade rather than each counting as a separate course. A row
  // matching the subject name itself (a printed overall grade) wins; otherwise
  // a synthetic aggregate row is created.
  if (input.policy.rollupSubscores) {
    const groups = new Map<string, GpaCourseRow[]>()
    for (const course of courses) {
      if (course.duplicate || course.gradePoints == null) continue
      const subjectKey = course.subject ? normalizeCourseName(course.subject) : (course.coreArea || course.normalizedName)
      const key = [course.schoolYear, course.term, course.termLabel, course.gradeLevel, subjectKey].join('|')
      const group = groups.get(key) || []
      group.push(course)
      groups.set(key, group)
    }
    for (const members of groups.values()) {
      const distinctNames = new Set(members.map(m => m.normalizedName))
      if (distinctNames.size < 2) continue
      const first = members[0]!
      const subjectName = members.find(m => m.subject)?.subject
      const subjectNorm = subjectName ? normalizeCourseName(subjectName) : undefined
      const overall = subjectNorm ? members.find(m => m.normalizedName === subjectNorm) : undefined
      const label = `${subjectName || first.coreArea || 'subject'} ${first.termLabel || first.term || ''}`.trim()
      if (overall) {
        for (const member of members) {
          if (member === overall) continue
          member.includeCore = false
          member.includeTotal = false
          member.subscoreOf = label
          member.excludeReason = `Sub-score averaged into ${label}`
        }
        continue
      }
      const average = members.reduce((sum, m) => sum + (m.gradePoints || 0), 0) / members.length
      for (const member of members) {
        member.includeCore = false
        member.includeTotal = false
        member.subscoreOf = label
        member.excludeReason = `Sub-score averaged into ${label}`
      }
      const memberAreas = new Set(members.map(m => m.coreArea).filter((a): a is CoreArea => !!a))
      const subjectArea = subjectNorm ? classifyCourseName(subjectNorm, input.policy.coreCourseMap) : 'ambiguous'
      const synthetic: GpaCourseRow = {
        name: subjectName || `Combined ${first.coreArea || 'subject'} grade`,
        normalizedName: subjectNorm || first.normalizedName,
        subject: subjectName,
        schoolYear: first.schoolYear,
        term: first.term,
        termLabel: first.termLabel,
        gradeLevel: first.gradeLevel,
        gradePoints: average,
        weight: TERM_WEIGHTS[first.term || 'other'],
        includeCore: false,
        includeTotal: false,
        synthesized: true,
        fileId: first.fileId,
        page: first.page
      }
      if (memberAreas.size === 1) {
        synthetic.coreArea = [...memberAreas][0]
        synthetic.classification = 'core'
        synthetic.includeCore = true
        synthetic.includeTotal = true
      } else if (subjectArea === 'noncore') {
        synthetic.classification = 'noncore'
        synthetic.includeTotal = true
      } else if (subjectArea === 'excluded') {
        synthetic.classification = 'excluded'
        synthetic.excludeReason = 'Non-academic mark'
      } else if (subjectArea && subjectArea !== 'ambiguous') {
        synthetic.coreArea = subjectArea
        synthetic.classification = 'core'
        synthetic.includeCore = true
        synthetic.includeTotal = true
      } else {
        synthetic.classification = 'ambiguous'
        synthetic.excludeReason = 'Unmapped subject'
        issues.push(issue('COURSE_AMBIGUOUS', 'warning', 'classification', `Sub-score subject "${subjectName || first.name}" is not mapped to a core area or approved non-core subject`, { scope: 'core' }))
      }
      courses.push(synthetic)
    }
  }

  // Ambiguity review: rows that never rolled up keep their own warning; rolled-up
  // sub-rows were classified by their subject heading instead.
  for (const course of ambiguousCourses) {
    if (course.subscoreOf) continue
    issues.push(issue('COURSE_AMBIGUOUS', 'warning', 'classification', `Course "${course.name}" is not mapped to a core area or approved non-core subject`, { fileId: course.fileId, scope: 'core' }))
  }

  // Coverage: group core rows by period; a period counts when it includes the
  // required number of distinct core areas; years = sum of period weights.
  const periods = new Map<string, { weight: number, areas: Set<CoreArea>, schoolYear?: string }>()
  for (const course of courses) {
    if (!course.includeCore || course.duplicate || !course.coreArea) continue
    const key = `${course.schoolYear || 'unknown'}|${course.term}|${course.termLabel || ''}`
    const period = periods.get(key) || { weight: TERM_WEIGHTS[course.term || 'other'], areas: new Set<CoreArea>(), schoolYear: course.schoolYear }
    period.areas.add(course.coreArea)
    periods.set(key, period)
  }
  let coverageYears = 0
  const coveredSchoolYears = new Set<string>()
  const partialPeriods: string[] = []
  for (const [key, period] of periods) {
    if (period.areas.size >= input.policy.coreAreasRequiredPerPeriod) {
      coverageYears += period.weight
      if (period.schoolYear) coveredSchoolYears.add(period.schoolYear)
    } else {
      partialPeriods.push(key)
    }
  }
  if (partialPeriods.length) {
    issues.push(issue('PERIOD_INCOMPLETE_CORE', 'warning', 'coverage', `${partialPeriods.length} period(s) lack all ${input.policy.coreAreasRequiredPerPeriod} core areas: ${partialPeriods.slice(0, 4).join('; ')}`))
  }
  for (const year of input.policy.requiredSchoolYears) {
    if (!coveredSchoolYears.has(year)) {
      issues.push(issue('SCHOOL_YEAR_MISSING', 'blocking', 'coverage', `No complete core coverage found for required school year ${year}`))
    }
  }
  if (input.policy.currentSchoolYear) {
    const required = input.policy.currentYearRequiredRounds.includes(input.roundKey || '')
    if (required && !coveredSchoolYears.has(input.policy.currentSchoolYear)) {
      issues.push(issue('CURRENT_YEAR_MISSING', 'blocking', 'coverage', `Round ${input.roundKey} requires grades from ${input.policy.currentSchoolYear}`))
    }
  }
  if (coverageYears < input.policy.requiredCoverageYears) {
    issues.push(issue('COVERAGE_INSUFFICIENT', 'blocking', 'coverage', `Complete core coverage is ${coverageYears.toFixed(2)} years; ${input.policy.requiredCoverageYears} required`))
  }

  // GPA math per scope: sum(points * weight) / sum(weight)
  const results: GpaScopeResult[] = []
  for (const scope of ['core', 'total'] as const) {
    const rows = courses.filter(c => (scope === 'core' ? c.includeCore : c.includeTotal) && !c.duplicate && c.gradePoints != null)
    const numerator = rows.reduce((sum, c) => sum + (c.gradePoints! * (c.weight || 0)), 0)
    const denominator = rows.reduce((sum, c) => sum + (c.weight || 0), 0)
    const value = denominator > 0 ? numerator / denominator : null
    const method = denominator > 0
      ? ([...new Set(rows.map(r => r.term))].length === 1
          ? (rows[0]?.term === 'semester' ? 'semester_course_grades' : rows[0]?.term === 'annual' ? 'full_course_calculation' : 'full_course_calculation')
          : 'mixed_course_periods')
      : undefined
    results.push({ scope, method, value, numerator, denominator, coverageYears: scope === 'core' ? coverageYears : 0, complete: coverageYears >= input.policy.requiredCoverageYears })
  }
  if (results.every(r => r.denominator === 0)) {
    issues.push(issue('NO_GRADES', 'blocking', 'grades', 'No usable letter grades were extracted from the documents'))
  }
  if (!printedGpas.length) {
    issues.push(issue('NO_PRINTED_GPA', 'info', 'extraction', 'No printed cumulative GPA was found for comparison'))
  }

  return {
    courses,
    printedGpas,
    results,
    issues,
    identity: { studentName, schoolName, gradeLevel, documentType: [...documentTypes].join(','), legible: !anyIllegible },
    nameCheck
  }
}

/** Whether a run can be auto-accepted under the policy. */
export function canAutoAccept(output: CalculationOutput, policy: GpaDocumentsPolicy): boolean {
  if (!policy.autoAccept) return false
  const core = output.results.find(r => r.scope === 'core')
  if (!core?.complete || core.value == null) return false
  return !output.issues.some(i => i.severity === 'blocking' || i.severity === 'warning')
}

/** Multiplier applied when staff accepts a partial (incomplete-coverage) result. */
export function partialAcceptanceMultiplier(output: CalculationOutput, policy: GpaDocumentsPolicy): number {
  const core = output.results.find(r => r.scope === 'core')
  return partialFilesMultiplier(core?.coverageYears ?? 0, policy)
}
