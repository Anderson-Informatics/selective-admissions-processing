import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { reportWorksheet } from './excel'
import { ehsCurrentHsAdmissionsRoster } from './ehsCurrentHsAdmissions'
import { unlinkedHsptReport } from './unlinkedHspt'
import type { ReportContext } from './types'

const ctx: ReportContext = {
  submissions: [{ submissionId: 'sub-1', submissionIdInt: 12345, applicationId: 'app-1', mappedFields: {} }],
  gpaRecords: new Map(), reviewsBySubmission: new Map(), labels: [], cycle: {}
}

describe('report Excel exports', () => {
  for (const report of [ehsCurrentHsAdmissionsRoster, unlinkedHsptReport]) {
    it(`includes the hidden submissionId in ${report.key}`, () => {
      expect(report.columns.some(column => column.key === 'submissionId')).toBe(false)
      const sheet = reportWorksheet(report.columns, report.buildRows(ctx))
      expect(XLSX.utils.sheet_to_json(sheet)).toEqual([expect.objectContaining({ 'Submission ID': 'sub-1' })])
    })
  }

  it('does not duplicate an already displayed submissionId column', () => {
    const sheet = reportWorksheet([{ key: 'submissionId', header: 'ID' }], [{ submissionId: 'sub-1' }])
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([['ID'], ['sub-1']])
  })

  it('includes identifier headers even for an empty report', () => {
    const sheet = reportWorksheet([{ key: 'name', header: 'Name' }], [])
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([['Submission ID', 'Name']])
  })

  it('rejects exports whose rows are missing submissionId', () => {
    expect(() => reportWorksheet([], [{ name: 'Student' }])).toThrow('submissionId')
  })
})
