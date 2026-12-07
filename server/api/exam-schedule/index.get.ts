import { CycleModel } from '~~/server/models/Cycle'
import { MetadataModel } from '~~/server/models/Metadata'
import { SubmissionModel } from '~~/server/models/Submission'
import { detectSessions, EXAM_LOCATIONS, examSeasonYear, formatSessionDateShort, normalizeExamSchedulingConfig, resolveSessionDate } from '~~/server/utils/examScheduling'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  await connectDb()
  const query = getQuery(event)
  const cycle = query.cycleId
    ? await CycleModel.findById(String(query.cycleId)).lean()
    : await CycleModel.findOne({ active: true }).lean()
  if (!cycle) throw createError({ statusCode: 404, statusMessage: 'Cycle not found' })

  const [submissions, labels] = await Promise.all([
    SubmissionModel.find({ cycleId: String(cycle._id) }).select('submissionId status labelIds').lean(),
    MetadataModel.find({ type: 'label' }).select('externalId name').lean()
  ])
  const config = normalizeExamSchedulingConfig(cycle.examScheduling as Record<string, unknown> | undefined)
  const now = new Date()
  const seasonYear = examSeasonYear((cycle as { year?: string }).year)
  const sessions = detectSessions(submissions, labels, config.sessionLabelPattern)
    .filter(session => session.count > 0)
    .map(session => ({ ...session, date: formatSessionDateShort(session.name, now, seasonYear) }))
    .sort((a, b) => (resolveSessionDate(a.name, now, seasonYear)?.getTime() || 0) - (resolveSessionDate(b.name, now, seasonYear)?.getTime() || 0))
  return {
    cycleId: String(cycle._id),
    config,
    sessions,
    locations: Object.values(EXAM_LOCATIONS).map(location => ({
      key: location.key,
      name: location.name,
      groups: location.groupDefs
    }))
  }
})
