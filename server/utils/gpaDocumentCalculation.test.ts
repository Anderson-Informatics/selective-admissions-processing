import { describe, expect, it } from 'vitest'
import { calculateGpaDocument, canAutoAccept, matchStudentName, partialAcceptanceMultiplier, TERM_WEIGHTS } from './gpaDocumentCalculation'
import { classifyCourseName, inferGradeLevelFromName, inferTermFromLabel, normalizeGpaDocumentsPolicy, normalizeCourseName, normalizeSchoolYear } from './gpaDocumentPolicy'
import type { DocumentExtraction } from './gpaDocumentExtraction'

const policy = (overrides: Record<string, unknown> = {}) => normalizeGpaDocumentsPolicy({
  enabled: true,
  requiredSchoolYears: ['2024-25', '2025-26'],
  ...overrides
})

const baseExtraction = (courses: DocumentExtraction['courses'], extras: Partial<DocumentExtraction> = {}): DocumentExtraction => ({
  studentName: 'Jane Doe',
  schoolName: 'Lincoln Middle',
  gradeLevel: '8',
  documentType: 'report_card',
  legible: true,
  printedGpas: [],
  courses,
  ...extras
})

function fullCoverageCourses(schoolYear = '2025-26', quarters = ['Q1', 'Q2', 'Q3', 'Q4']): DocumentExtraction['courses'] {
  const out: DocumentExtraction['courses'] = []
  for (const name of ['Math', 'English', 'Science', 'Social Studies']) {
    for (const q of quarters) {
      out.push({ name, schoolYear, term: 'quarter', termLabel: q, gradeRaw: 'A', gradeLetter: 'A' })
    }
  }
  return out
}

const APPLICANT = { firstName: 'Jane', lastName: 'Doe', fullName: 'Jane Doe' }

describe('matchStudentName', () => {
  it('matches exact names', () => {
    expect(matchStudentName('Jane Doe', APPLICANT)).toBe('match')
    expect(matchStudentName('DOE, JANE', APPLICANT)).toBe('match')
    expect(matchStudentName('Jane A. Doe', APPLICANT)).toBe('match')
  })
  it('returns ambiguous on surname-only agreement', () => {
    expect(matchStudentName('John Doe', APPLICANT)).toBe('ambiguous')
  })
  it('returns mismatch for different names', () => {
    expect(matchStudentName('Alex Smith', APPLICANT)).toBe('mismatch')
  })
  it('returns missing when no name visible', () => {
    expect(matchStudentName(undefined, APPLICANT)).toBe('missing')
  })
})

describe('calculateGpaDocument', () => {
  it('computes a complete core GPA at 1.5 years of coverage', () => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26', ['Q1', 'Q2'])]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      roundKey: '1',
      policy: policy()
    })
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.coverageYears).toBeCloseTo(1.5)
    expect(core.value).toBeCloseTo(4.0)
    expect(core.complete).toBe(true)
    expect(output.nameCheck).toBe('match')
  })

  it('flags incomplete coverage below 1.5 years', () => {
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(fullCoverageCourses('2025-26')) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.coverageYears).toBeCloseTo(1.0)
    expect(core.complete).toBe(false)
    expect(output.issues.some(i => i.code === 'COVERAGE_INSUFFICIENT' && i.severity === 'blocking')).toBe(true)
    expect(output.issues.some(i => i.code === 'SCHOOL_YEAR_MISSING')).toBe(true)
  })

  it('flags periods missing a full core set', () => {
    // Only math+science (2 areas) in a quarter
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' },
      { name: 'Science', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'B' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    expect(output.issues.some(i => i.code === 'PERIOD_INCOMPLETE_CORE')).toBe(true)
  })

  it('does not auto-accept non-letter grades', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'semester', termLabel: 'S1', gradeRaw: '94%' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ autoAccept: true })
    })
    expect(output.issues.some(i => i.code === 'GRADE_PERCENTAGE')).toBe(true)
    expect(canAutoAccept(output, policy({ autoAccept: true }))).toBe(false)
  })

  it('flags plus/minus letter grades for review', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A-' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    expect(output.issues.some(i => i.code === 'GRADE_PLUS_MINUS')).toBe(true)
  })

  it('converts +/- grades to points when the scale is enabled', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: 'A-' }, // 3.7
      { name: 'English', schoolYear: '2025-26', term: 'annual', gradeRaw: 'B+' }, // 3.3
      { name: 'Science', schoolYear: '2025-26', term: 'annual', gradeRaw: 'C-' }, // 1.7
      { name: 'Social Studies', schoolYear: '2025-26', term: 'annual', gradeRaw: 'D+' } // 1.3
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ plusMinusEnabled: true })
    })
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.value).toBeCloseTo((3.7 + 3.3 + 1.7 + 1.3) / 4, 4)
    expect(output.issues.some(i => i.code === 'GRADE_PLUS_MINUS')).toBe(false)
  })

  it('caps A+ at 4.3 or 4.0 per policy', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: 'A+' }
    ]
    const run = (p: ReturnType<typeof policy>) => calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: p
    }).courses[0]!
    expect(run(policy({ plusMinusEnabled: true, aPlusAs43: true })).gradePoints).toBe(4.3)
    expect(run(policy({ plusMinusEnabled: true, aPlusAs43: false })).gradePoints).toBe(4)
  })

  it('keeps F variants at 0 when the scale is enabled', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: 'F+' },
      { name: 'English', schoolYear: '2025-26', term: 'annual', gradeRaw: 'F-' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ plusMinusEnabled: true })
    })
    expect(output.courses.every(c => c.gradePoints === 0)).toBe(true)
  })

  it('blocks on illegible or progress-report documents', () => {
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction([], { documentType: 'progress_report' }) }],
      applicant: APPLICANT,
      policy: policy()
    })
    expect(output.issues.some(i => i.code === 'PROGRESS_REPORT' && i.severity === 'blocking')).toBe(true)
  })

  it('dedupes repeated course rows and flags grade conflicts', () => {
    const row = { name: 'Math', schoolYear: '2025-26', term: 'quarter' as const, termLabel: 'Q1' }
    const courses: DocumentExtraction['courses'] = [
      { ...row, gradeRaw: 'A', gradeLetter: 'A' },
      { ...row, gradeRaw: 'B', gradeLetter: 'B' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    expect(output.courses.filter(c => c.duplicate).length).toBe(1)
    expect(output.issues.some(i => i.code === 'DUPLICATE_CONFLICT')).toBe(true)
  })

  it('enforces the current-year requirement only for configured rounds', () => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26', ['Q1', 'Q2'])]
    const p = policy({ currentSchoolYear: '2026-27', currentYearRequiredRounds: ['2'] })
    const r1 = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, roundKey: '1', policy: p })
    const r2 = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, roundKey: '2', policy: p })
    expect(r1.issues.some(i => i.code === 'CURRENT_YEAR_MISSING')).toBe(false)
    expect(r2.issues.some(i => i.code === 'CURRENT_YEAR_MISSING' && i.severity === 'blocking')).toBe(true)
  })

  it('computes weighted GPA across term types', () => {
    // A(4) annual + B(3) semester => (4*1 + 3*0.5)/1.5 = 3.6667
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: 'A' },
      { name: 'English', schoolYear: '2025-26', term: 'semester', termLabel: 'S1', gradeRaw: 'B' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.value).toBeCloseTo((4 + 1.5) / 1.5, 4)
  })
})

describe('canAutoAccept / partialAcceptanceMultiplier', () => {
  it('auto-accepts only clean complete runs when enabled', () => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26')]
    const output = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, policy: policy() })
    expect(canAutoAccept(output, policy({ autoAccept: true }))).toBe(true)
    expect(canAutoAccept(output, policy({ autoAccept: false }))).toBe(false)
  })

  it('returns coverage-band multipliers for partial acceptance', () => {
    const courses = fullCoverageCourses('2025-26') // 1.0 year
    const output = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, policy: policy() })
    expect(partialAcceptanceMultiplier(output, policy())).toBe(0.6)
  })
})

describe('normalizeCourseName', () => {
  it('normalizes labels for mapping', () => {
    const p = policy()
    expect(normalizeCourseName('  MATH 7 ')).toBe('math 7')
    expect(p.coreCourseMap[normalizeCourseName('  MATH 7 ')]).toBe('math')
    expect(normalizeCourseName('English/Language Arts (ELA)')).toBe('english language arts ela')
  })
})

describe('TERM_WEIGHTS', () => {
  it('encodes the period weights', () => {
    expect(TERM_WEIGHTS.annual).toBe(1)
    expect(TERM_WEIGHTS.semester).toBe(0.5)
    expect(TERM_WEIGHTS.quarter).toBe(0.25)
  })
})

describe('normalizeSchoolYear', () => {
  it('canonicalizes common encodings', () => {
    for (const value of ['2024-25', '2024-2025', '2024/25', '2024 25', '24-25', '24.25', '24/25', '\'24-\'25', '2425', '2024', 'Track 24/25', 'SY 2024-2025', '2024-25 School Year']) {
      expect(normalizeSchoolYear(value)).toBe('2024-25')
    }
  })
  it('leaves unparseable or mismatched values raw', () => {
    expect(normalizeSchoolYear('')).toBeUndefined()
    expect(normalizeSchoolYear('24.27')).toBe('24.27')
    expect(normalizeSchoolYear('unknown')).toBe('unknown')
  })
})

describe('classifyCourseName', () => {
  const map = policy().coreCourseMap
  it('matches core subjects inside longer names', () => {
    expect(classifyCourseName('ela 7', map)).toBe('ela')
    expect(classifyCourseName('social studies 6', map)).toBe('social')
    expect(classifyCourseName('math 8', map)).toBe('math')
    expect(classifyCourseName('science 6', map)).toBe('science')
  })
  it('prefers longer keys so noncore overrides apply', () => {
    expect(classifyCourseName('computer science', map)).toBe('noncore')
    expect(classifyCourseName('physical education', map)).toBe('noncore')
  })
  it('honorifics normalize away so base keys match', () => {
    expect(classifyCourseName(normalizeCourseName('Advanced Mathematics'), map)).toBe('math')
    expect(classifyCourseName(normalizeCourseName('Accelerated English'), map)).toBe('ela')
  })
  it('returns ambiguous for unmapped names', () => {
    expect(classifyCourseName('underwater basket weaving', map)).toBe('ambiguous')
  })
})

describe('inferGradeLevelFromName', () => {
  it('infers grade digits after grade-labeled stems', () => {
    expect(inferGradeLevelFromName('ELA 7')).toBe(7)
    expect(inferGradeLevelFromName('Social Studies 6')).toBe(6)
    expect(inferGradeLevelFromName('Math 8')).toBe(8)
    expect(inferGradeLevelFromName('Science 5')).toBe(5)
  })
  it('rejects course-level digits on leveled subjects', () => {
    expect(inferGradeLevelFromName('Algebra 1')).toBeUndefined()
    expect(inferGradeLevelFromName('Spanish 2')).toBeUndefined()
    expect(inferGradeLevelFromName('Band 7')).toBeUndefined()
    expect(inferGradeLevelFromName('Computer Science 7')).toBeUndefined()
  })
  it('explicit grade phrases always infer', () => {
    expect(inferGradeLevelFromName('English Grade 7')).toBe(7)
    expect(inferGradeLevelFromName('History 7th Grade')).toBe(7)
  })
})

describe('inferTermFromLabel', () => {
  it('maps common period labels', () => {
    expect(inferTermFromLabel('Q2')).toBe('quarter')
    expect(inferTermFromLabel('3rd Quarter')).toBe('quarter')
    expect(inferTermFromLabel('Sem 1')).toBe('semester')
    expect(inferTermFromLabel('Fall')).toBe('semester')
    expect(inferTermFromLabel('T2')).toBe('trimester')
    expect(inferTermFromLabel('Final')).toBe('annual')
    expect(inferTermFromLabel('')).toBeUndefined()
  })
})

describe('extraction-noise resilience', () => {
  it('unifies "24.25" style years and classifies ELA-style names into coverage', () => {
    // Full core set for two quarters written as '24.25' — should count 0.5yr toward 2024-25.
    const courses: DocumentExtraction['courses'] = []
    for (const name of ['ELA 7', 'Math 7', 'Science 7', 'Social Studies 7']) {
      for (const q of ['Q1', 'Q2']) {
        courses.push({ name, schoolYear: '24.25', termLabel: q, gradeRaw: 'A' })
      }
    }
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses, { gradeLevel: '7' }) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.coverageYears).toBeCloseTo(0.5)
    expect(core.value).toBeCloseTo(4.0)
    expect(output.issues.some(i => i.code === 'COURSE_AMBIGUOUS')).toBe(false)
    expect(output.issues.some(i => i.code === 'TERM_UNKNOWN')).toBe(false)
    expect(output.courses.every(c => c.schoolYear === '2024-25')).toBe(true)
    expect(output.courses.every(c => c.gradeLevel === 7)).toBe(true)
    // 2024-25 coverage exists so no SCHOOL_YEAR_MISSING for it; 2025-26 still missing.
    expect(output.issues.filter(i => i.code === 'SCHOOL_YEAR_MISSING').length).toBe(1)
    expect(output.issues.some(i => i.code === 'SCHOOL_YEAR_MISSING' && i.message.includes('2024-25'))).toBe(false)
  })

  it('averages subject sub-scores into one term grade instead of overweighting them', () => {
    // ELA has 4 sub-rows (B,B,A,A → 3.5); Science/Math/Social each one row (A=4).
    // Flat counting would give ELA 4x weight; rollup gives each subject equal weight.
    const courses: DocumentExtraction['courses'] = []
    for (const [name, g] of [['Reading', 'B'], ['Writing', 'B'], ['Language', 'A'], ['Speaking & Listening', 'A']] as const) {
      courses.push({ name, subject: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: g })
    }
    courses.push({ name: 'Mathematics', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' })
    courses.push({ name: 'Science', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' })
    courses.push({ name: 'Social Studies', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' })
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const subs = output.courses.filter(c => c.subscoreOf)
    expect(subs.length).toBe(4)
    const synthetic = output.courses.find(c => c.synthesized)!
    expect(synthetic.gradePoints).toBeCloseTo(3.5)
    const core = output.results.find(r => r.scope === 'core')!
    // 4 subjects × 0.25 weight; ELA at 3.5, others at 4 → (3.5+4+4+4)/4 = 3.875
    expect(core.value).toBeCloseTo(3.875)
  })

  it('prefers a printed overall subject grade over its sub-scores', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'B' },
      { name: 'Reading', subject: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' },
      { name: 'Writing', subject: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const overall = output.courses.find(c => c.name === 'ELA')!
    expect(overall.includeCore).toBe(true)
    expect(output.courses.filter(c => c.subscoreOf).length).toBe(2)
    expect(output.courses.some(c => c.synthesized)).toBe(false)
  })

  it('counts every row separately when sub-score rollup is off', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Reading', subject: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' },
      { name: 'Writing', subject: 'ELA', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q1', gradeRaw: 'B' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ rollupSubscores: false })
    })
    expect(output.courses.every(c => !c.subscoreOf && !c.synthesized)).toBe(true)
  })
})
