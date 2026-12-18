import { z } from 'zod'
import { ApplicationModel } from '../../models/Application'
import { ScoreRecordModel } from '../../models/ScoreRecord'
import { SubmissionModel } from '../../models/Submission'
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
  const withdrawnIds = await SubmissionModel.distinct('submissionId', { cycleId: parsed.data.cycleId, status: /^withdrawn$/i })
  const scoreRecords = await ScoreRecordModel.find({ cycleId: parsed.data.cycleId, applicationId: { $in: applications.map(application => String(application._id)) }, submissionId: { $nin: withdrawnIds } })
    .select('applicationId placementPathway')
    .lean()
  const scoreStats = new Map<string, { count: number, decision: boolean }>()
  for (const record of scoreRecords) {
    const stats = scoreStats.get(record.applicationId) || { count: 0, decision: false }
    stats.count += 1
    stats.decision ||= record.placementPathway === 'decision'
    scoreStats.set(record.applicationId, stats)
  }
  return applications
    .map((application) => {
      const stats = scoreStats.get(String(application._id)) || { count: 0, decision: false }
      const reports = reportsForApplication(application.name)
        .filter(report => (!report.requiresScoreRecords || stats.count > 0) && (!report.decisionPathwayOnly || stats.decision))
        .map(report => ({ key: report.key, name: report.name, description: report.description }))
      return { applicationId: String(application._id), applicationName: application.name, reports }
    })
    .filter(entry => entry.reports.length > 0)
})
