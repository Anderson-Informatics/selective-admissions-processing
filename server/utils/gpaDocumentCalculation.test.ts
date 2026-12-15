import { describe, expect, it } from 'vitest'
import { calculateGpaDocument, assessGpaDocuments, matchStudentName, TERM_WEIGHTS } from './gpaDocumentCalculation'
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
      policy: policy()
    })
    expect(output.issues.some(i => i.code === 'GRADE_PERCENTAGE')).toBe(true)
    expect(output.results.find(r => r.scope === 'core')?.value).toBeNull()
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

  it('treats missing grades as informational, not blocking', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'quarter', termLabel: 'Q2' } // course present, no mark
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f1', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    const missing = output.issues.filter(i => i.code === 'GRADE_MISSING')
    expect(missing.length).toBe(1)
    expect(missing[0]!.severity).toBe('info')
    expect(output.issues.some(i => i.code === 'GRADE_UNRECOGNIZED')).toBe(false)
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

describe('advisory assessment', () => {
  const analyze = (courses: DocumentExtraction['courses'], overrides: Partial<DocumentExtraction> = {}, extractions?: { fileId: string, extraction: DocumentExtraction }[]) => {
    const p = policy({ requiredSchoolYears: [] })
    const output = calculateGpaDocument({ extractions: extractions || [{ fileId: 'f', extraction: baseExtraction(courses, overrides) }], applicant: APPLICANT, policy: p })
    return { output, assessment: assessGpaDocuments(output, p), policy: p }
  }

  it('keeps headerless continuation pages when document context agrees', () => {
    const courses = fullCoverageCourses('2024-25')
    const { assessment } = analyze(courses, {}, [
      { fileId: 'header', extraction: baseExtraction([], { schoolYear: '2024-25' }) },
      { fileId: 'page', extraction: baseExtraction(courses, { studentName: undefined, schoolYear: undefined, gradeLevel: undefined }) }
    ])
    expect(assessment.outcome).toBe('likely_incomplete')
    expect(assessment.reasons).not.toContain('NAME_MISSING')
    expect(assessment.reasons).not.toContain('PAGE_IDENTITY_UNCERTAIN')
  })

  it('treats missing applicant identity as uncertainty', () => {
    const p = policy({ requiredSchoolYears: [] })
    const output = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(fullCoverageCourses()) }], applicant: {}, policy: p })
    expect(assessGpaDocuments(output, p).outcome).toBe('needs_review')
  })

  it.each([5, 6])('assesses %s distinct quarters without double-counting', (quarters) => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26')].filter(c => c.schoolYear === '2024-25' || Number(c.termLabel?.slice(1)) <= quarters - 4)
    const { assessment } = analyze(courses)
    expect(assessment.coverageYears).toBe(quarters / 4)
    expect(assessment.outcome).toBe(quarters === 6 ? 'appears_complete' : 'likely_incomplete')
  })

  it('counts overlapping annual and quarter evidence once', () => {
    const annual = fullCoverageCourses('2024-25').filter(c => c.termLabel === 'Q1').map(c => ({ ...c, term: 'annual' as const, termLabel: 'Year' }))
    const { assessment } = analyze([...annual, ...fullCoverageCourses('2024-25'), ...annual])
    expect(assessment.coverageYears).toBe(1)
    expect(assessment.outcome).toBe('likely_incomplete')
  })

  it('counts three semesters as 1.5 years', () => {
    const courses = [...fullCoverageCourses('2024-25').filter(c => ['Q1', 'Q2'].includes(c.termLabel!)), ...fullCoverageCourses('2025-26').filter(c => c.termLabel === 'Q1')].map(c => ({ ...c, term: 'semester' as const, termLabel: c.termLabel?.replace('Q', 'S') }))
    expect(analyze(courses).assessment).toMatchObject({ coverageYears: 1.5, outcome: 'appears_complete' })
  })

  it('separates grade conversion problems from document coverage', () => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26')].map(c => ({ ...c, gradeRaw: '95%', gradeLetter: undefined }))
    const { output, assessment } = analyze(courses)
    expect(output.results[0]?.value).toBeNull()
    expect(assessment.outcome).toBe('appears_complete')
  })

  it.each([{ studentName: undefined }, { studentName: 'Someone Else' }, { legible: false }])('flags clear identity or legibility deficiencies', (overrides) => {
    expect(analyze(fullCoverageCourses('2024-25'), overrides).assessment.outcome).toBe('likely_incomplete')
  })

  it('checks all extracted identities, not only the first name', () => {
    const courses = fullCoverageCourses('2024-25')
    expect(analyze(courses, {}, [{ fileId: 'one', extraction: baseExtraction(courses) }, { fileId: 'two', extraction: baseExtraction(courses, { studentName: 'Someone Else' }) }]).assessment.outcome).toBe('likely_incomplete')
  })

  it('does not turn provider errors or unknown periods into applicant deficiencies', () => {
    const { output, policy: p } = analyze(fullCoverageCourses('2024-25'))
    expect(assessGpaDocuments(output, p, [...output.issues, { code: 'EXTRACTION_ERROR', severity: 'blocking', stage: 'extraction', scope: 'both', retryable: true, message: 'unavailable' }]).outcome).toBe('needs_review')
    expect(analyze(fullCoverageCourses('2024-25').map(c => ({ ...c, termLabel: 'Unknown' }))).assessment.outcome).toBe('needs_review')
  })

  it('marks clean complete documents as appearing complete without acceptance', () => {
    const courses = [...fullCoverageCourses('2024-25'), ...fullCoverageCourses('2025-26')]
    const output = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, policy: policy() })
    expect(assessGpaDocuments(output, policy()).outcome).toBe('appears_complete')
  })

  it('flags confidently insufficient coverage', () => {
    const courses = fullCoverageCourses('2025-26') // 1.0 year
    const output = calculateGpaDocument({ extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }], applicant: APPLICANT, policy: policy() })
    expect(assessGpaDocuments(output, policy()).outcome).toBe('likely_incomplete')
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
    expect(inferTermFromLabel('Q1B')).toBe('quarter')
    expect(inferTermFromLabel('Q4B')).toBe('quarter')
    expect(inferTermFromLabel('M1M')).toBe('quarter')
    expect(inferTermFromLabel('M4M')).toBe('quarter')
    expect(inferTermFromLabel('MP2')).toBe('quarter')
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

describe('numeric standards marks', () => {
  it('converts 1-4 numeric marks and rolls standard rows up per quarter', () => {
    // Standards-based card: 4 core subjects, each with graded standard rows
    // marked once per quarter under Q1B/Q2B-style labels.
    const courses: DocumentExtraction['courses'] = []
    const subjects: Record<string, string[]> = {
      'Mathematics': ['I can compute fluently with multi digit numbers', 'I can apply arithmetic to algebraic expressions'],
      'Social Studies': ['Population and Migration', 'Culture'],
      'ELA': ['Reading Informational Text', 'Writing', 'Language'],
      'Science': ['Life Science', 'Earth Science']
    }
    for (const [subject, standards] of Object.entries(subjects)) {
      for (const q of ['Q1B', 'Q2B']) {
        for (const name of standards) {
          courses.push({ name, subject, schoolYear: '2024-25', termLabel: q, gradeRaw: '4' })
        }
      }
    }
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: ['2024-25'], requiredCoverageYears: 0.5 })
    })
    const synthetics = output.courses.filter(c => c.synthesized)
    expect(synthetics.length).toBe(8) // 4 subjects × 2 quarters
    expect(synthetics.every(c => c.classification === 'core' && c.includeCore && c.includeTotal)).toBe(true)
    expect(output.courses.filter(c => c.subscoreOf).length).toBe(18)
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.value).toBeCloseTo(4.0)
    expect(core.coverageYears).toBeCloseTo(0.5)
    expect(output.issues.some(i => i.code === 'GRADE_PERCENTAGE')).toBe(false)
    expect(output.issues.some(i => i.code === 'COURSE_AMBIGUOUS')).toBe(false)
    expect(output.issues.some(i => i.code === 'TERM_UNKNOWN')).toBe(false)
  })

  it('still flags numeric grades outside the numeric marks map', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: '87' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy()
    })
    expect(output.issues.some(i => i.code === 'GRADE_PERCENTAGE')).toBe(true)
  })

  it('honors an empty numeric marks map when disabled', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'Math', schoolYear: '2025-26', term: 'annual', gradeRaw: '3' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ numericGradePoints: false })
    })
    expect(output.courses[0]!.gradePoints).toBeUndefined()
    expect(output.issues.some(i => i.code === 'GRADE_PERCENTAGE')).toBe(true)
  })

  it('excludes non-academic marked sections from every scope', () => {
    const courses: DocumentExtraction['courses'] = [
      { name: 'I complete homework', subject: 'Habits of Success', schoolYear: '2024-25', termLabel: 'Q1B', gradeRaw: '3' },
      { name: 'I show respect', subject: 'Habits of Success', schoolYear: '2024-25', termLabel: 'Q1B', gradeRaw: '4' },
      { name: 'Math', schoolYear: '2024-25', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: [] })
    })
    const synthetic = output.courses.find(c => c.synthesized)!
    expect(synthetic.classification).toBe('excluded')
    expect(synthetic.includeCore).toBe(false)
    expect(synthetic.includeTotal).toBe(false)
    expect(output.courses.filter(c => c.subscoreOf).length).toBe(2)
    expect(output.issues.some(i => i.code === 'COURSE_AMBIGUOUS')).toBe(false)
    const total = output.results.find(r => r.scope === 'total')!
    expect(total.value).toBeCloseTo(4.0) // only the Math row counts
  })

  it('classifies a generically-labeled graded row by its section heading', () => {
    // Growth-scale card: 'Academic' course-mark rows under '8th <subject>' headings
    const courses: DocumentExtraction['courses'] = [
      { name: 'Academic', subject: '8th Social Studies', schoolYear: '2026-27', termLabel: 'M1M', gradeRaw: 'B' },
      { name: 'Academic', subject: '8th Math', schoolYear: '2026-27', termLabel: 'M1M', gradeRaw: 'A' },
      { name: 'Academic', subject: '8th Science', schoolYear: '2026-27', termLabel: 'M1M', gradeRaw: 'B' },
      { name: 'Academic', subject: '8th English Language Arts', schoolYear: '2026-27', termLabel: 'M1M', gradeRaw: 'B' },
      { name: 'Academic', subject: 'Middle School Dance', schoolYear: '2026-27', termLabel: 'M1M', gradeRaw: 'A' }
    ]
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses, { gradeLevel: '8' }) }],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: ['2026-27'], requiredCoverageYears: 0.25 })
    })
    const [social, math, science, ela, dance] = output.courses
    expect(social!.coreArea).toBe('social')
    expect(math!.coreArea).toBe('math')
    expect(science!.coreArea).toBe('science')
    expect(ela!.coreArea).toBe('ela')
    expect(dance!.classification).toBe('noncore')
    expect(output.courses.slice(0, 4).every(c => c.includeCore && c.includeTotal)).toBe(true)
    const core = output.results.find(r => r.scope === 'core')!
    expect(core.value).toBeCloseTo(3.25) // A,B,B,B → 4+3+3+3 / 4
    expect(core.coverageYears).toBeCloseTo(0.25)
    expect(output.issues.some(i => i.code === 'COURSE_AMBIGUOUS')).toBe(false)
    expect(output.issues.some(i => i.code === 'TERM_UNKNOWN')).toBe(false)
  })

  it('shares a consistent document year and grade level across split-document uploads', () => {
    // One report card split across two images: the header is only on page 1.
    const courses: DocumentExtraction['courses'] = []
    for (const name of ['Math', 'English', 'Science', 'Social Studies']) {
      courses.push({ name, term: 'quarter', termLabel: 'Q1B', gradeRaw: 'A' })
    }
    const output = calculateGpaDocument({
      extractions: [
        { fileId: 'f1', extraction: baseExtraction([], { schoolYear: '24/25', gradeLevel: '6' }) },
        { fileId: 'f2', extraction: baseExtraction(courses, { schoolYear: undefined, gradeLevel: undefined }) }
      ],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: ['2024-25'], requiredCoverageYears: 0.25 })
    })
    expect(output.courses.every(c => c.schoolYear === '2024-25' && c.gradeLevel === 6)).toBe(true)
    expect(output.issues.some(i => i.code === 'SCHOOL_YEAR_MISSING' && i.message.includes('2024-25'))).toBe(false)
  })

  it('does not share the year across files when documents disagree', () => {
    const output = calculateGpaDocument({
      extractions: [
        { fileId: 'f1', extraction: baseExtraction([{ name: 'Math', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' }], { schoolYear: '2024-25' }) },
        { fileId: 'f2', extraction: baseExtraction([{ name: 'English', term: 'quarter', termLabel: 'Q1', gradeRaw: 'A' }], { schoolYear: '2025-26' }) }
      ],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: [] })
    })
    // Each row keeps its own file's year; no year bleeds across documents.
    expect(output.courses[0]!.schoolYear).toBe('2024-25')
    expect(output.courses[1]!.schoolYear).toBe('2025-26')
  })

  it('inherits document-level school year and grade level onto rows missing them', () => {
    const courses: DocumentExtraction['courses'] = []
    for (const name of ['Math', 'English', 'Science', 'Social Studies']) {
      courses.push({ name, term: 'quarter', termLabel: 'Q1B', gradeRaw: 'A' })
    }
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses, { schoolYear: '24/25', gradeLevel: '6' }) }],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: ['2024-25'], requiredCoverageYears: 0.25 })
    })
    expect(output.courses.every(c => c.schoolYear === '2024-25' && c.gradeLevel === 6)).toBe(true)
    expect(output.issues.some(i => i.code === 'SCHOOL_YEAR_MISSING' && i.message.includes('2024-25'))).toBe(false)
  })

  it('does not dedupe identical standard text reported under different subjects', () => {
    const courses: DocumentExtraction['courses'] = []
    for (const subject of ['Art', 'Music']) {
      for (const name of ['I can actively engage in learning activities', 'I can show respect']) {
        courses.push({ name, subject, schoolYear: '2024-25', termLabel: 'Q1B', gradeRaw: '3' })
      }
    }
    const output = calculateGpaDocument({
      extractions: [{ fileId: 'f', extraction: baseExtraction(courses) }],
      applicant: APPLICANT,
      policy: policy({ requiredSchoolYears: [] })
    })
    expect(output.courses.every(c => !c.duplicate)).toBe(true)
    expect(output.courses.filter(c => c.synthesized).length).toBe(2) // one per subject
    expect(output.issues.some(i => i.code === 'DUPLICATE_CONFLICT')).toBe(false)
  })
})
