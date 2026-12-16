import { describe, expect, it } from 'vitest'
import { assessGpaDocumentCompleteness } from './gpaDocumentCompleteness'
import { normalizeGpaDocumentsPolicy } from './gpaDocumentPolicy'
import type { DocumentExtraction } from './gpaDocumentExtraction'

const policy = normalizeGpaDocumentsPolicy({
  enabled: true,
  requiredSchoolYears: ['2024-25', '2025-26'],
  currentSchoolYear: '2026-27',
  currentYearExpectedCoverage: 0.25,
  requiredTotalYears: 1.5
})
const applicant = { firstName: 'Jane', lastName: 'Doe' }
const file = { fileId: 'f1', fileName: 'grades.pdf' }

function extraction(overrides: Partial<DocumentExtraction> = {}): DocumentExtraction {
  return {
    studentName: 'Jane Doe',
    schoolName: 'Example Middle School',
    legible: true,
    schoolYears: [],
    ...overrides
  }
}

describe('GPA document completeness', () => {
  it('emits every expected year for each file and marks 1.5 years ready', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [{ ...file, extraction: extraction({
        schoolYears: [
          { schoolYear: '2024-25', coverage: 1, periods: [{ label: 'Annual', start: 0, end: 1 }] },
          { schoolYear: '2025-26', coverage: 0.5, periods: [{ label: 'Semester 1', start: 0, end: 0.5 }] },
          { schoolYear: '2026-27', coverage: 0.25, periods: [{ label: 'Q1', start: 0, end: 0.25 }] }
        ]
      }) }]
    })
    expect(output.completion.estimatedStatus).toBe('ready_for_calculation')
    expect(output.completion.totalYearsAvailable).toBe(1.75)
    expect(output.completion.totalAnnualGradesAvailable).toBe(100)
    expect(output.completion.yearChecks).toHaveLength(3)
    expect(output.completion.yearChecks.map(row => row.fileName)).toEqual(['grades.pdf', 'grades.pdf', 'grades.pdf'])
    expect(output.completion.yearChecks[1]).toMatchObject({ annualGradesAvailable: 50, gradesPresent: true, nameMatch: true, schoolPresent: true })
    expect(output.completion.yearSummaries).toHaveLength(3)
    expect(output.completion.yearSummaries[1]).toMatchObject({ schoolYear: '2025-26', fileNames: ['grades.pdf'], annualGradesAvailable: 50, gradesPresent: true })
  })

  it('combines different term systems across files without double-counting overlapping periods', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [
        { ...file, extraction: extraction({ schoolYears: [
          { schoolYear: '2025-26', coverage: 0.5, periods: [{ label: 'Trimester 1', start: 0, end: 1 / 3 }, { label: 'Trimester 2', start: 1 / 3, end: 2 / 3 }] },
          { schoolYear: '2026-27', coverage: 0.25, periods: [{ label: 'Q1', start: 0, end: 0.25 }] }
        ] }) },
        { fileId: 'f2', fileName: 'second.pdf', extraction: extraction({ schoolYears: [
          { schoolYear: '2025-26', coverage: 0.5, periods: [{ label: 'Trimester 2', start: 1 / 3, end: 2 / 3 }, { label: 'Trimester 3', start: 2 / 3, end: 1 }] },
          { schoolYear: '2026-27', coverage: 0.25, periods: [{ label: 'Q1', start: 0, end: 0.25 }] }
        ] }) }
      ]
    })
    expect(output.completion.filesProcessed).toBe(2)
    expect(output.completion.totalYearsAvailable).toBe(1.25)
    expect(output.completion.estimatedStatus).toBe('incomplete')
    expect(output.completion.missingSchoolYears).toEqual(['2024-25'])
  })

  it('caps current-year evidence at the configured expected coverage', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [{ ...file, extraction: extraction({ schoolYears: [
        { schoolYear: '2025-26', coverage: 1, periods: [{ label: 'Annual', start: 0, end: 1 }] },
        { schoolYear: '2026-27', coverage: 0.5, periods: [{ label: 'Q1+Q2', start: 0, end: 0.5 }] }
      ] }) }]
    })
    expect(output.completion.totalYearsAvailable).toBe(1.25) // current year is capped at the configured .25 expectation
    expect(output.completion.estimatedStatus).toBe('incomplete')
    expect(output.completion.missingSchoolYears).toEqual(['2024-25'])
  })

  it.each([
    'Doe, Jane M',
    'Jane Doe',
    'Jane Marie Doe',
    'Doe J M'
  ])('accepts common printed-name variation %s', (studentName) => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [{ ...file, extraction: extraction({ studentName }) }]
    })
    expect(output.issues.map(issue => issue.code)).not.toEqual(expect.arrayContaining(['NAME_MISMATCH', 'NAME_AMBIGUOUS']))
    expect(output.completion.yearChecks.every(row => row.nameMatch)).toBe(true)
  })

  it('treats name-format variants across files as the same student', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [
        { ...file, extraction: extraction({ studentName: 'Doe, Jane M' }) },
        { fileId: 'f2', fileName: 'second.pdf', extraction: extraction({ studentName: 'Jane Marie Doe' }) }
      ]
    })
    expect(output.issues.map(issue => issue.code)).not.toContain('MULTIPLE_STUDENT_NAMES')
  })

  it('still flags genuinely different student names across files', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [
        { ...file, extraction: extraction({ studentName: 'Jane Doe' }) },
        { fileId: 'f2', fileName: 'second.pdf', extraction: extraction({ studentName: 'John Smith' }) }
      ]
    })
    expect(output.issues.map(issue => issue.code)).toContain('MULTIPLE_STUDENT_NAMES')
  })

  it('parses a comma-formatted applicant name when explicit first/last fields are absent', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant: { fullName: 'Doe, Jane M' },
      extractions: [{ ...file, extraction: extraction({ studentName: 'Jane Marie Doe' }) }]
    })
    expect(output.issues.map(issue => issue.code)).not.toContain('NAME_MISMATCH')
    expect(output.completion.yearChecks.every(row => row.nameMatch)).toBe(true)
  })

  it('marks missing identity or school evidence as document errors', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [{ ...file, extraction: extraction({ studentName: 'John Smith', schoolName: undefined }) }]
    })
    expect(output.completion.estimatedStatus).toBe('document_errors')
    expect(output.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['NAME_MISMATCH', 'SCHOOL_NAME_MISSING']))
    expect(output.completion.yearChecks.every(row => !row.nameMatch)).toBe(true)
  })

  it('marks illegible documents as document errors', () => {
    const output = assessGpaDocumentCompleteness({
      policy,
      applicant,
      extractions: [{ ...file, extraction: extraction({ legible: false }) }]
    })
    expect(output.completion.estimatedStatus).toBe('document_errors')
    expect(output.issues.map(issue => issue.code)).toContain('DOCUMENT_ILLEGIBLE')
  })
})
