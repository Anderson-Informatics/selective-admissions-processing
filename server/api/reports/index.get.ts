import { z } from 'zod'
import { ApplicationModel } from '../../models/Application'
import { reportsForApplication } from '../../utils/reports'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const parsed = z.object({
    cycleId: z.string().regex(/^[a-f\d]{24}$/i)
  }).safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  await connectDb()
  const applications = await ApplicationModel.find({ cycleId: parsed.data.cycleId, active: true })
    .select('name')
    .sort({ name: 1 })
    .lean()
  return applications
    .map(application => ({
      applicationId: String(application._id),
      applicationName: application.name,
      reports: reportsForApplication(application.name).map(report => ({
        key: report.key,
        name: report.name,
        description: report.description
      }))
    }))
    .filter(entry => entry.reports.length > 0)
})
