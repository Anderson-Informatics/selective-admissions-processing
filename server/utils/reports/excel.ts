import * as XLSX from 'xlsx'
import type { ReportColumn } from './types'

export function reportWorksheet(columns: ReportColumn[], rows: Record<string, unknown>[]): XLSX.WorkSheet {
  const exportColumns = columns.some(column => column.key === 'submissionId')
    ? columns
    : [{ key: 'submissionId', header: 'Submission ID' }, ...columns]
  if (rows.some(row => typeof row.submissionId !== 'string' || !row.submissionId.trim())) {
    throw new Error('Report export requires a submissionId for every row.')
  }
  const headers = exportColumns.map(column => column.header)
  const data = rows.map(row => Object.fromEntries(exportColumns.map(column => [column.header, row[column.key]])))
  return XLSX.utils.json_to_sheet(data, { header: headers })
}
