// ---------------------------------------------------------------------------
// GPA document processing policy
//
// Normalizes `Application.scoring.gpaDocuments` into a typed policy. All
// defaults are strict: unknown courses/scales flag for review rather than
// guessing, and auto-accept is opt-in per application.
// ---------------------------------------------------------------------------

export type CoreArea = 'ela' | 'math' | 'science' | 'social'
/** 'excluded' rows carry marks but are non-academic (conduct/effort): kept as evidence, counted in no scope. */
export type CourseClass = CoreArea | 'noncore' | 'excluded'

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
  /** Normalized course name → core area, 'noncore', or 'excluded'. Unmapped names are ambiguous → review. */
  coreCourseMap: Record<string, CourseClass>
  /** Letter grade → points (unweighted 4.0 profile). */
  gradePoints: Record<string, number>
  /** Bare numeric mark → points, for standards-based scales (1–4). Numbers not in the map still flag for review. */
  numericGradePoints: Record<string, number>
  /** Subject stems whose trailing digit denotes a grade level (ELA 7 → 7). */
  gradeLevelStems: string[]
  /** Leveled-course subjects whose digits are course sequence, not grade (Algebra 1). */
  gradeLevelDenyStems: string[]
  /** Convert +/- grades (A- = 3.7, B+ = 3.3) instead of flagging them for review. */
  plusMinusEnabled: boolean
  /** When +/- grades count, whether A+ is worth 4.3 or capped at 4.0. */
  aPlusAs43: boolean
  /** Average sub-category rows into one subject term grade per period. */
  rollupSubscores: boolean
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

export const DEFAULT_NUMERIC_GRADE_POINTS: Record<string, number> = {
  1: 1, 2: 2, 3: 3, 4: 4
}

export const DEFAULT_CORE_COURSE_MAP: Record<string, CourseClass> = {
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
  'world studies': 'social', 'global studies': 'social', 'world cultures': 'social',
  'european studies': 'social', 'european history': 'social', 'american studies': 'social',
  'michigan studies': 'social', 'eastern hemisphere': 'social', 'western hemisphere': 'social',
  'world geography': 'social', 'economics': 'social', 'government': 'social',
  'political science': 'social', 'current events': 'social', 'ancient history': 'social',
  'modern history': 'social', 'african american history': 'social', 'psychology': 'social',
  // Explicit noncore defaults (kept so common rows don't churn review)
  'physical education': 'noncore', 'pe': 'noncore', 'gym': 'noncore', 'health': 'noncore',
  'health and pe': 'noncore', 'health pe': 'noncore',
  'art': 'noncore', 'music': 'noncore', 'band': 'noncore', 'choir': 'noncore', 'orchestra': 'noncore', 'dance': 'noncore',
  'spanish': 'noncore', 'french': 'noncore', 'world language': 'noncore',
  'advisory': 'noncore', 'homeroom': 'noncore', 'attendance': 'noncore',
  'technology': 'noncore', 'computer science': 'noncore', 'stem': 'noncore',
  // Non-academic marked sections (conduct/effort/SEL) — evidence only, never counted
  'habits of success': 'excluded', 'social emotional learning': 'excluded',
  'work skills': 'excluded', 'social skills': 'excluded', 'conduct': 'excluded',
  'citizenship': 'excluded', 'effort': 'excluded', 'behavior': 'excluded', 'behaviour': 'excluded'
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
    .replace(/\b(advanced|accelerated|honors|hon|gifted|magnet)\b/g, ' ')
    .replace(/[^a-z0-9.-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const DEFAULT_GRADE_LEVEL_STEMS = [
  'ela', 'english', 'language arts', 'reading', 'writing', 'literature',
  'math', 'mathematics', 'science', 'social studies', 'history'
]

export const DEFAULT_GRADE_LEVEL_DENY_STEMS = [
  'algebra', 'geometry', 'precalculus', 'calculus', 'statistics', 'trigonometry',
  'spanish', 'french', 'german', 'latin', 'chinese', 'arabic', 'japanese', 'italian',
  'band', 'choir', 'orchestra', 'art', 'music', 'computer', 'technology',
  'stem', 'drama', 'theater', 'theatre', 'avid', 'pe', 'physical education',
  'health', 'world language', 'photography', 'ceramics', 'robotics', 'engineering'
]

function wordPhraseRe(phrase: string): RegExp {
  const escaped = phrase.trim().split(/\s+/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i')
}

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
  // A 4-digit start year anywhere in the label, optionally followed by an end year.
  const four = raw.match(/\b(20\d{2})\s*[-–—/.]?\s*(20\d{2}|\d{2})\b/) || raw.match(/\b(20\d{2})\b/)
  if (four) {
    const start = Number(four[1])
    const end = four[2] ? Number(four[2]) % 100 : undefined
    if (end === undefined || end === (start + 1) % 100) return canon(start)
    return raw
  }
  // A consecutive two-digit pair: '24/25', '24-25', '24 25', '2425'.
  const pair = raw.match(/\b(\d{2})\s*[-–—/. ]\s*(\d{2})\b/) || raw.match(/\b(\d{2})(\d{2})\b/)
  if (pair && Number(pair[2]) === (Number(pair[1]) + 1) % 100) return canon(2000 + Number(pair[1]))
  return raw
}

/** Infers a term type from its printed label when extraction left it unknown. */
export function inferTermFromLabel(termLabel: unknown): 'annual' | 'semester' | 'trimester' | 'quarter' | undefined {
  const s = String(termLabel ?? '').toLowerCase()
  if (!s) return undefined
  if (/\bq[1-4][a-z]?\b|\bqtr\b|quarter|\b[1-4](?:st|nd|rd|th)\s*q|\bm[1-4]m\b|\bmp[1-4]\b|\bmarking\s*period\b/.test(s)) return 'quarter'
  if (/\btri\b|trimester|\bt[1-3]\b/.test(s)) return 'trimester'
  if (/\bsem\b|semester|\bs[12]\b|\bfall\b|\bspring\b|\bwinter\b/.test(s)) return 'semester'
  if (/\b(year|annual|final|yr|cum)\b/.test(s)) return 'annual'
  return undefined
}

/**
 * Infers a student grade level from a course name like 'ELA 7' or 'Social
 * Studies 6'. Explicit 'Grade 7'-style phrases always infer; bare trailing
 * digits (5-12) only infer when the remaining stem is a grade-labeled subject
 * and not a leveled course (Algebra 1, Spanish 2, Band 7 are sequence numbers).
 */
export function inferGradeLevelFromName(name: unknown, stems: string[] = DEFAULT_GRADE_LEVEL_STEMS, denyStems: string[] = DEFAULT_GRADE_LEVEL_DENY_STEMS): number | undefined {
  const s = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return undefined
  const explicit = s.match(/\b(?:grade|gr)\s*(\d{1,2})\b/) || s.match(/\b(\d{1,2})(?:st|nd|rd|th)\s*grade\b/) || s.match(/\bg\s*(\d{1,2})\b/)
  if (explicit) {
    const n = Number(explicit[1])
    return n >= 1 && n <= 12 ? n : undefined
  }
  if (denyStems.some(d => wordPhraseRe(d).test(s))) return undefined
  if (!stems.some(stem => wordPhraseRe(stem).test(s))) return undefined
  const trailing = s.match(/\b(\d{1,2})$/)
  if (!trailing) return undefined
  const n = Number(trailing[1])
  return n >= 5 && n <= 12 ? n : undefined
}

/**
 * Classifies a normalized course name against the course map using
 * longest-phrase-wins containment ('ELA 7' → 'ela'). Longer keys beat shorter
 * ones ('computer science' beats 'science'); ties across different areas are
 * ambiguous and flagged for review.
 */
export function classifyCourseName(normalizedName: string, map: Record<string, CourseClass>): CourseClass | 'ambiguous' {
  const name = ` ${normalizedName} `
  const entries = Object.entries(map)
    .filter(([key]) => key)
    .sort((a, b) => (b[0].split(' ').length - a[0].split(' ').length) || (b[0].length - a[0].length))
  const topLen = (key: string) => key.split(' ').length
  let best: { area: CourseClass, words: number } | undefined
  const tiedAreas = new Set<string>()
  for (const [key, area] of entries) {
    if (best && topLen(key) < best.words) break
    if (!wordPhraseRe(key).test(name)) continue
    if (!best) best = { area, words: topLen(key) }
    tiedAreas.add(area)
  }
  if (!best) return 'ambiguous'
  if (tiedAreas.size > 1) return 'ambiguous'
  return best.area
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
    coreCourseMap: { ...DEFAULT_CORE_COURSE_MAP, ...Object.fromEntries(Object.entries(coreCourseMap).map(([k, v]) => [normalizeCourseName(k), v as CourseClass])) },
    gradePoints: { ...DEFAULT_GRADE_POINTS, ...Object.fromEntries(Object.entries(gradePoints).map(([k, v]) => [k.trim().toLowerCase(), Number(v)])) },
    numericGradePoints: config.numericGradePoints === false
      ? {}
      : { ...DEFAULT_NUMERIC_GRADE_POINTS, ...Object.fromEntries(Object.entries((config.numericGradePoints && typeof config.numericGradePoints === 'object' ? config.numericGradePoints : {}) as Record<string, unknown>).map(([k, v]) => [k.trim(), Number(v)]).filter(([k, v]) => k && Number.isFinite(v))) },
    gradeLevelStems: [...DEFAULT_GRADE_LEVEL_STEMS, ...strings(config.gradeLevelStems)],
    gradeLevelDenyStems: [...DEFAULT_GRADE_LEVEL_DENY_STEMS, ...strings(config.gradeLevelDenyStems)],
    plusMinusEnabled: config.plusMinusEnabled === true,
    aPlusAs43: config.aPlusAs43 !== false,
    rollupSubscores: config.rollupSubscores !== false,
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

/**
 * Points for a letter grade plus an optional +/- modifier. When
 * policy.plusMinusEnabled is on, a modifier shifts the base by 0.3
 * (A- = 3.7, B+ = 3.3); A+ is policy.aPlusAs43 ? 4.3 : 4.0; F never
 * goes below 0. Returns undefined for unmapped letters.
 */
export function gradePointsFor(letter: string, modifier: string | undefined, policy: GpaDocumentsPolicy): number | undefined {
  const base = policy.gradePoints[letter.toLowerCase()]
  if (typeof base !== 'number') return undefined
  if (!modifier || !policy.plusMinusEnabled) return base
  if (letter.toLowerCase() === 'f') return base
  if (modifier === '+') {
    if (letter.toLowerCase() === 'a') return policy.aPlusAs43 ? 4.3 : base
    return base + 0.3
  }
  if (modifier === '-') return Math.max(0, base - 0.3)
  return base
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
