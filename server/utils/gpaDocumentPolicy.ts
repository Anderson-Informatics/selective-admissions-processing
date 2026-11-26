// ---------------------------------------------------------------------------
// GPA document processing policy
//
// Normalizes `Application.scoring.gpaDocuments` into a typed policy. All
// defaults are strict: unknown courses/scales flag for review rather than
// guessing, and auto-accept is opt-in per application.
// ---------------------------------------------------------------------------

export type CoreArea = 'ela' | 'math' | 'science' | 'social'

export interface GpaDocumentsPolicy {
  enabled: boolean
  /** formFieldIds whose uploaded files are treated as academic GPA documents. */
  uploadFieldIds: string[]
  /** Submittable label name regexes: submission must have include and lack exclude labels. */
  includeLabelPattern: string
  excludeLabelPattern: string
  /** Minimum school years of completed core coverage for a complete result. */
  requiredCoverageYears: number
  /** Core areas required per counted period (ela/math/science/social). */
  coreAreasRequiredPerPeriod: number
  /** School years (e.g. '2024-25') whose grades must be present. */
  requiredSchoolYears: string[]
  /** Round keys where grades from `currentSchoolYear` are required (else optional). */
  currentSchoolYear?: string
  currentYearRequiredRounds: string[]
  /** Normalized course name → core area or 'noncore'. Unmapped names are ambiguous → review. */
  coreCourseMap: Record<string, CoreArea | 'noncore'>
  /** Letter grade → points (unweighted 4.0 profile). */
  gradePoints: Record<string, number>
  /** Coverage-years band → multiplier for staff-accepted partial results (e.g. {'1':0.6,'0.5':0.4}). */
  partialMultiplierMap: Record<string, number>
  /** Allow fully-clean complete results to auto-accept without staff review. */
  autoAccept: boolean
  maxFileBytes: number
  maxPdfPages: number
  maxPagesPerStudent: number
  maxBytesPerStudent: number
  maxImageMegapixels: number
}

export const POLICY_VERSION = 'gpaDocuments.v1'

export const DEFAULT_GRADE_POINTS: Record<string, number> = {
  a: 4, b: 3, c: 2, d: 1, f: 0
}

export const DEFAULT_CORE_COURSE_MAP: Record<string, CoreArea | 'noncore'> = {
  // English/Language Arts
  'english': 'ela', 'english language arts': 'ela', 'ela': 'ela', 'language arts': 'ela',
  'reading': 'ela', 'writing': 'ela', 'literature': 'ela', 'english language': 'ela',
  'advanced english language arts': 'ela', 'advanced english': 'ela',
  // Mathematics
  'math': 'math', 'mathematics': 'math', 'advanced math': 'math', 'advanced mathematics': 'math',
  'pre algebra': 'math', 'pre-algebra': 'math', 'algebra': 'math', 'algebra 1': 'math', 'algebra i': 'math',
  'geometry': 'math', 'math 6': 'math', 'math 7': 'math', 'math 8': 'math',
  // Science
  'science': 'science', 'advanced science': 'science', 'general science': 'science',
  'life science': 'science', 'earth science': 'science', 'physical science': 'science',
  'science 6': 'science', 'science 7': 'science', 'science 8': 'science',
  // Social Studies
  'social studies': 'social', 'social science': 'social', 'history': 'social',
  'us history': 'social', 'u.s. history': 'social', 'american history': 'social',
  'world history': 'social', 'geography': 'social', 'civics': 'social',
  'advanced social studies': 'social',
  // Explicit noncore defaults (kept so common rows don't churn review)
  'physical education': 'noncore', 'pe': 'noncore', 'gym': 'noncore', 'health': 'noncore',
  'art': 'noncore', 'music': 'noncore', 'band': 'noncore', 'choir': 'noncore', 'orchestra': 'noncore',
  'spanish': 'noncore', 'french': 'noncore', 'world language': 'noncore',
  'advisory': 'noncore', 'homeroom': 'noncore', 'conduct': 'noncore', 'attendance': 'noncore',
  'technology': 'noncore', 'computer science': 'noncore', 'stem': 'noncore'
}

export const DEFAULT_PARTIAL_MULTIPLIER_MAP: Record<string, number> = {
  1.25: 0.8,
  1: 0.6,
  0.5: 0.4,
  0.25: 0.2
}

const DEFAULT_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPdfPages: 30,
  maxPagesPerStudent: 100,
  maxBytesPerStudent: 100 * 1024 * 1024,
  maxImageMegapixels: 40
}

export function normalizeCourseName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/\b(gr|grade)\s*\d+\b/g, ' ')
    .replace(/[^a-z0-9.-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeGpaDocumentsPolicy(raw: unknown): GpaDocumentsPolicy {
  const config = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const limits = (config.limits && typeof config.limits === 'object' ? config.limits : {}) as Record<string, unknown>
  const coreCourseMap = (config.coreCourseMap && typeof config.coreCourseMap === 'object' ? config.coreCourseMap : {}) as Record<string, unknown>
  const gradePoints = (config.gradePoints && typeof config.gradePoints === 'object' ? config.gradePoints : {}) as Record<string, unknown>
  const partialMultiplierMap = (config.partialMultiplierMap && typeof config.partialMultiplierMap === 'object' ? config.partialMultiplierMap : {}) as Record<string, unknown>
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback)
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [])
  return {
    enabled: config.enabled === true,
    uploadFieldIds: strings(config.uploadFieldIds),
    includeLabelPattern: typeof config.includeLabelPattern === 'string' && config.includeLabelPattern.trim() ? config.includeLabelPattern : '^\\s*ood\\b',
    excludeLabelPattern: typeof config.excludeLabelPattern === 'string' && config.excludeLabelPattern.trim() ? config.excludeLabelPattern : '^\\s*opt[-\\s]?in\\s*$',
    requiredCoverageYears: num(config.requiredCoverageYears, 1.5),
    coreAreasRequiredPerPeriod: Math.min(4, Math.max(1, Math.round(num(config.coreAreasRequiredPerPeriod, 4)))),
    requiredSchoolYears: strings(config.requiredSchoolYears),
    currentSchoolYear: typeof config.currentSchoolYear === 'string' && config.currentSchoolYear.trim() ? config.currentSchoolYear.trim() : undefined,
    currentYearRequiredRounds: strings(config.currentYearRequiredRounds),
    coreCourseMap: { ...DEFAULT_CORE_COURSE_MAP, ...Object.fromEntries(Object.entries(coreCourseMap).map(([k, v]) => [normalizeCourseName(k), v as CoreArea | 'noncore'])) },
    gradePoints: { ...DEFAULT_GRADE_POINTS, ...Object.fromEntries(Object.entries(gradePoints).map(([k, v]) => [k.trim().toLowerCase(), Number(v)])) },
    partialMultiplierMap: { ...DEFAULT_PARTIAL_MULTIPLIER_MAP, ...Object.fromEntries(Object.entries(partialMultiplierMap).map(([k, v]) => [k, Number(v)])) },
    autoAccept: config.autoAccept === true,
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

/** Multiplier for a staff-accepted partial files result based on coverage years. */
export function partialFilesMultiplier(coverageYears: number, policy: GpaDocumentsPolicy): number {
  const bands = Object.entries(policy.partialMultiplierMap)
    .map(([key, value]) => ({ min: Number(key), value }))
    .filter(band => Number.isFinite(band.min) && Number.isFinite(band.value))
    .sort((a, b) => b.min - a.min)
  const band = bands.find(b => coverageYears >= b.min)
  return band ? band.value : 0
}
