// ---------------------------------------------------------------------------
// GPA document completeness policy
//
// Normalizes `Application.scoring.gpaDocuments` into a typed policy. The
// active policy is deliberately limited to document discovery and estimated
// completeness: it contains no course-classification or GPA-calculation rules.
// ---------------------------------------------------------------------------

export interface ExpectedSchoolYearRule {
  schoolYear: string
  /** Fraction of the school year expected to be covered at this point (0–1). */
  targetCoverage: number
}

export interface GpaDocumentsPolicy {
  enabled: boolean
  /** formFieldIds whose uploaded files are treated as academic GPA documents. */
  uploadFieldIds: string[]
  /** Submittable label name regexes: submission must have include and lack exclude labels. */
  includeLabelPattern: string
  excludeLabelPattern: string
  /** Completed school years (e.g. '2024-25') expected to have all four quarters. */
  requiredSchoolYears: string[]
  /** In-progress school year (e.g. '2026-27') expected to have partial grade coverage. */
  currentSchoolYear?: string
  /** Fraction of `currentSchoolYear` expected so far; default 0.25 (Q1), later 0.5 (Q1+Q2). */
  currentYearExpectedCoverage: number
  /** Total school-year coverage needed for readiness, across all expected years. */
  requiredTotalYears: number
  maxFileBytes: number
  maxPdfPages: number
  maxPagesPerStudent: number
  maxBytesPerStudent: number
  maxImageMegapixels: number
}

export const POLICY_VERSION = 'gpaDocuments.completeness.v1'

const DEFAULT_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPdfPages: 30,
  maxPagesPerStudent: 100,
  maxBytesPerStudent: 100 * 1024 * 1024,
  maxImageMegapixels: 40
}

const DEFAULT_REQUIRED_SCHOOL_YEARS = ['2024-25', '2025-26']
const DEFAULT_CURRENT_SCHOOL_YEAR = '2026-27'
const DEFAULT_CURRENT_YEAR_EXPECTED_COVERAGE = 0.25
const DEFAULT_REQUIRED_TOTAL_YEARS = 1.5

/**
 * Canonicalizes school-year labels to 'YYYY-YY'. Accepts '2024-25',
 * '2024-2025', '24-25', '24.25', '24/25', "'24-'25", '2425', and bare '2024',
 * embedded anywhere in the label ('Track 24/25', 'SY 2024-2025').
 * Returns the trimmed original when no valid year pattern is found.
 */
export function normalizeSchoolYear(value: unknown): string | undefined {
  const raw = String(value ?? '').trim().replace(/[’']/g, '')
  if (!raw) return undefined
  const canon = (start: number) => `${start}-${String((start + 1) % 100).padStart(2, '0')}`
  const four = raw.match(/\b(20\d{2})\s*[-–—/.]?\s*(20\d{2}|\d{2})\b/) || raw.match(/\b(20\d{2})\b/)
  if (four) {
    const start = Number(four[1])
    const end = four[2] ? Number(four[2]) % 100 : undefined
    if (end === undefined || end === (start + 1) % 100) return canon(start)
    return raw
  }
  const pair = raw.match(/\b(\d{2})\s*[-–—/. ]\s*(\d{2})\b/) || raw.match(/\b(\d{2})(\d{2})\b/)
  if (pair && Number(pair[2]) === (Number(pair[1]) + 1) % 100) return canon(2000 + Number(pair[1]))
  return raw
}

export function expectedSchoolYearRules(policy: GpaDocumentsPolicy): ExpectedSchoolYearRule[] {
  const rules = new Map<string, ExpectedSchoolYearRule>()
  for (const rawYear of policy.requiredSchoolYears) {
    const schoolYear = normalizeSchoolYear(rawYear)
    if (schoolYear) rules.set(schoolYear, { schoolYear, targetCoverage: 1 })
  }
  const currentYear = normalizeSchoolYear(policy.currentSchoolYear)
  if (currentYear) {
    rules.set(currentYear, {
      schoolYear: currentYear,
      targetCoverage: Math.min(1, Math.max(0, policy.currentYearExpectedCoverage))
    })
  }
  return [...rules.values()]
}

export function normalizeGpaDocumentsPolicy(raw: unknown): GpaDocumentsPolicy {
  const config = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const limits = (config.limits && typeof config.limits === 'object' ? config.limits : {}) as Record<string, unknown>
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback)
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [])
  const requiredSchoolYears = strings(config.requiredSchoolYears)
  return {
    enabled: config.enabled === true,
    uploadFieldIds: strings(config.uploadFieldIds),
    includeLabelPattern: typeof config.includeLabelPattern === 'string' && config.includeLabelPattern.trim() ? config.includeLabelPattern : '^\\s*ood\\b',
    excludeLabelPattern: typeof config.excludeLabelPattern === 'string' && config.excludeLabelPattern.trim() ? config.excludeLabelPattern : '^\\s*opt[-\\s]?in\\s*$',
    requiredSchoolYears: requiredSchoolYears.length ? requiredSchoolYears : DEFAULT_REQUIRED_SCHOOL_YEARS,
    currentSchoolYear: typeof config.currentSchoolYear === 'string' && config.currentSchoolYear.trim()
      ? config.currentSchoolYear.trim()
      : DEFAULT_CURRENT_SCHOOL_YEAR,
    currentYearExpectedCoverage: num(config.currentYearExpectedCoverage, DEFAULT_CURRENT_YEAR_EXPECTED_COVERAGE),
    requiredTotalYears: num(config.requiredTotalYears, DEFAULT_REQUIRED_TOTAL_YEARS),
    maxFileBytes: num(limits.maxFileBytes, DEFAULT_LIMITS.maxFileBytes),
    maxPdfPages: num(limits.maxPdfPages, DEFAULT_LIMITS.maxPdfPages),
    maxPagesPerStudent: num(limits.maxPagesPerStudent, DEFAULT_LIMITS.maxPagesPerStudent),
    maxBytesPerStudent: num(limits.maxBytesPerStudent, DEFAULT_LIMITS.maxBytesPerStudent),
    maxImageMegapixels: num(limits.maxImageMegapixels, DEFAULT_LIMITS.maxImageMegapixels)
  }
}

export function getGpaDocumentsPolicy(scoring: unknown): GpaDocumentsPolicy {
  const config = (scoring && typeof scoring === 'object' ? scoring : {}) as Record<string, unknown>
  return normalizeGpaDocumentsPolicy(config.gpaDocuments)
}
