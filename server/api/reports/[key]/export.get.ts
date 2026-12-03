import * as XLSX from 'xlsx'
import { z } from 'zod'
import { recordDisclosure } from '../../../utils/disclosureAudit'
import { loadReportRows } from '../../../utils/reports'

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const key = getRouterParam(event, 'key') || ''
  const parsed = z.object({
    cycleId: z.string().regex(/^[a-f\d]{24}$/i),
    applicationId: z.string().regex(/^[a-f\d]{24}$/i)
  }).safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'cycleId and applicationId are required' })
  await connectDb()
  const { report, application, rows } = await loadReportRows(key, parsed.data.cycleId, parsed.data.applicationId)

  const headers = report.columns.map(column => column.header)
  const data = rows.map(row => Object.fromEntries(report.columns.map(column => [column.header, row[column.key]])))
  const worksheet = XLSX.utils.json_to_sheet(data, { header: headers })
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, report.name.slice(0, 31) || 'Report')
  const content = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer

  await recordDisclosure({
    actor: user.email,
    action: 'pii_export',
    entityType: 'report',
    entityId: parsed.data.cycleId,
    detail: { report: report.key, applicationId: parsed.data.applicationId, applicationName: application.name, rows: rows.length }
  })

  setResponseHeader(event, 'Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  setResponseHeader(event, 'Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${report.key}.xlsx`)}`)
  return content
})
