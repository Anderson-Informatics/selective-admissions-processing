import { z } from 'zod'
import { loadReportRows } from '../../../utils/reports'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const key = getRouterParam(event, 'key') || ''
  const parsed = z.object({
    cycleId: z.string().regex(/^[a-f\d]{24}$/i),
    applicationId: z.string().regex(/^[a-f\d]{24}$/i)
  }).safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'cycleId and applicationId are required' })
  await connectDb()
  const { report, rows } = await loadReportRows(key, parsed.data.cycleId, parsed.data.applicationId)
  return { key: report.key, name: report.name, description: report.description, columns: report.columns, rows }
})
