import { describe, expect, it } from 'vitest'
import { unlinkedHsptReport } from './unlinkedHspt'
import type { ReportContext, ReportSubmission } from './types'

function context(submissions: ReportSubmission[]): ReportContext {
  return { submissions, gpaRecords: new Map(), reviewsBySubmission: new Map(), labels: [], cycle: {} }
}

function submission(overrides: Partial<ReportSubmission> = {}): ReportSubmission {
  return {
    submissionId: 'sub-1', submissionIdInt: 12345, applicationId: 'app-1', status: 'submitted',
    mappedFields: { FullName: 'Test Student', FirstName: 'Test', LastName: 'Student', DOB: '01/15/2011', DPSCD: 'Yes', DPSCDSchool: 'Munger' },
    ...overrides
  }
}

describe('unlinked HSPT report', () => {
  it('includes essential fields and both submission identifiers', () => {
    expect(unlinkedHsptReport.buildRows(context([submission()]))).toEqual([{
      submissionId: 'sub-1', submissionIdInt: 12345, fullName: 'Test Student', firstName: 'Test', lastName: 'Student',
      dob: '01/15/2011', dpscd: 'Yes', currentSchool: 'Munger'
    }])
  })

  it('excludes linked and withdrawn submissions but not taken-label or exempt applicants without a link', () => {
    const ctx = context([
      submission({ hsptResultId: 'result-1' }),
      submission({ status: 'wItHdRaWn' }),
      submission({ submissionId: 'taken', labelIds: ['hspt-taken'] }),
      submission({ submissionId: 'exempt', hsptResultId: '' })
    ])
    ctx.reviewsBySubmission.set('exempt', [{ submissionId: 'exempt', status: 'completed', mappedData: { HSPT_Taken: 'Exempt' } }])
    expect(unlinkedHsptReport.buildRows(ctx).map(row => row.submissionId)).toEqual(['taken', 'exempt'])
  })

  it('uses name and school fallbacks and leaves missing values blank', () => {
    const rows = unlinkedHsptReport.buildRows(context([
      submission({ mappedFields: { FirstName: ' Other ', LastName: ' Student ', DPSCD: 'No', OODSchool: 'Charter', DPSCDSchool: 'Ignored' } }),
      submission({ submissionIdInt: undefined, mappedFields: {} })
    ]))
    expect(rows[0]).toMatchObject({ fullName: 'Other Student', dpscd: 'No', currentSchool: 'Charter', dob: '' })
    expect(rows[1]).toMatchObject({ submissionIdInt: '', fullName: '', currentSchool: '', dpscd: 'No' })
  })

  it('is available only for the two exam application families', () => {
    const pattern = new RegExp(unlinkedHsptReport.applicationNamePattern, 'i')
    for (const name of ['9th Grade Exam HS Application - Fall 2027', 'Exam High School Application for Current High School Students 2027', '9th grade', 'Current HS']) {
      expect(pattern.test(name)).toBe(true)
    }
    for (const name of ['Middle School Application', 'Other 9th Grade Program', 'Non-Exam High School Application']) {
      expect(pattern.test(name)).toBe(false)
    }
  })
})
