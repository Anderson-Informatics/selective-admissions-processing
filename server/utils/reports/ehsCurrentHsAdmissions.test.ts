import { describe, expect, it } from 'vitest'
import { buildEhsCurrentHsAdmissionsRows, isHsptExempt, EHS_CURRENT_HS_REPORT_CONFIG } from './ehsCurrentHsAdmissions'
import type { ReportContext, ReportSubmission } from './types'

const labels = [
  { externalId: 'taken', name: 'HSPT Taken' },
  { externalId: 's1', name: 'HSPT Nov 21' },
  { externalId: 's2', name: 'HSPT Dec 5' },
  { externalId: 's3', name: 'HSPT Jan 9' }
]

function submission(overrides: Partial<ReportSubmission> = {}): ReportSubmission {
  return {
    submissionId: 'sub-1',
    submissionIdInt: 12345,
    applicationId: 'app-1',
    status: 'submitted',
    labelIds: [],
    mappedFields: {
      FullName: 'Test Student',
      DOB: '01/15/2011',
      GradeEntering: '10',
      AdmissionsTerm: 'Mid-Year',
      OODSchool: 'Out Of District Middle'
    },
    ...overrides
  }
}

function context(overrides: Partial<ReportContext> = {}): ReportContext {
  return {
    submissions: [],
    gpaRecords: new Map(),
    reviewsBySubmission: new Map(),
    labels,
    cycle: { year: '2027-2028', examScheduling: null },
    ...overrides
  }
}

describe('buildEhsCurrentHsAdmissionsRows', () => {
  it('keeps the requested term when the HSPT session is on or before the cutoff', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [submission({ labelIds: ['s2'] })]
    }))
    expect(rows[0]!.adjustedTerm).toBe('Mid-Year')
    expect(rows[0]!.requestedTerm).toBe('Mid-Year')
  })

  it('adjusts the term to Fall when the HSPT session is after the cutoff', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [submission({ labelIds: ['s3'] })]
    }))
    expect(rows[0]!.adjustedTerm).toBe('Fall')
    expect(rows[0]!.requestedTerm).toBe('Mid-Year')
  })

  it('keeps the requested term for HSPT-exempt students regardless of session date', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [submission({ labelIds: ['s3'] })],
      reviewsBySubmission: new Map([['sub-1', [{
        submissionId: 'sub-1',
        stageName: 'HSPT Verification',
        status: 'completed',
        mappedData: { HSPT_Taken: 'Exempt' }
      }]]])
    }))
    expect(rows[0]!.adjustedTerm).toBe('Mid-Year')
    expect(rows[0]!.hsptTaken).toBe('Y')
  })

  it('marks HSPT Taken from the label or a linked result; exempt counts as taken', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [
        submission({ submissionId: 'a', labelIds: ['taken'] }),
        submission({ submissionId: 'b', hsptResultId: 'r1' }),
        submission({ submissionId: 'c' })
      ]
    }))
    expect(rows[0]!.hsptTaken).toBe('Y')
    expect(rows[1]!.hsptTaken).toBe('Y')
    expect(rows[2]!.hsptTaken).toBe('N')
  })

  it('prefers DPSCDSchool for DPSCD students and OOD school otherwise', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [
        submission({ submissionId: 'a', mappedFields: { FullName: 'A', DPSCD: 'Yes', DPSCDSchool: 'Munger', OODSchool: 'Ignored' } }),
        submission({ submissionId: 'b', mappedFields: { FullName: 'B', DPSCD: 'No', OODSchool: 'Charter Middle' } })
      ]
    }))
    expect(rows[0]!.currentSchool).toBe('Munger')
    expect(rows[1]!.currentSchool).toBe('Charter Middle')
  })

  it('excludes withdrawn submissions', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [submission({ status: 'Withdrawn' }), submission({ submissionId: 'b' })]
    }))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.name).toBe('Test Student')
  })

  it('populates GPA from the resolved record and leaves it blank when unresolved', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({
      submissions: [submission({ submissionId: 'a' }), submission({ submissionId: 'b' })],
      gpaRecords: new Map([['a', { resolvedCumulativeGpa: 3.42, resolvedSource: 'dpscd' }]])
    }))
    expect(rows[0]!.gpa).toBe(3.42)
    expect(rows[1]!.gpa).toBe('')
  })

  it('builds the Submittable link from the submission id', () => {
    const rows = buildEhsCurrentHsAdmissionsRows(context({ submissions: [submission()] }))
    expect(rows[0]!.link).toBe('https://dpscd.submittable.com/submissions/sub-1')
  })
})

describe('isHsptExempt', () => {
  it('ignores incomplete reviews and non-exempt values', () => {
    expect(isHsptExempt([
      { submissionId: 's', status: 'in_progress', mappedData: { HSPT_Taken: 'Exempt' } },
      { submissionId: 's', status: 'completed', mappedData: { HSPT_Taken: 'Yes' } }
    ], EHS_CURRENT_HS_REPORT_CONFIG)).toBe(false)
    expect(isHsptExempt([
      { submissionId: 's', status: 'completed', mappedData: { HSPT_Taken: 'Exempt' } }
    ], EHS_CURRENT_HS_REPORT_CONFIG)).toBe(true)
  })
})
