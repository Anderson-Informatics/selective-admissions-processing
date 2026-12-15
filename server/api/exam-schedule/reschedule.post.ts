import { detectSessions, formatSessionDateLong, resolveSessionDate } from '~~/server/utils/examScheduling'
import { detectRescheduleCandidates, loadExamScheduleContext } from '~~/server/utils/examSchedulingRun'
import { createJob } from '~~/server/utils/jobs'

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  await connectDb()
  const body = await readBody<{ cycleId?: string, sessionLabelId?: string, dryRun?: boolean }>(event)
  if (!body.cycleId || !body.sessionLabelId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId and sessionLabelId are required' })
  }

  const context = await loadExamScheduleContext(body.cycleId)
  if (!context) throw createError({ statusCode: 404, statusMessage: 'Cycle not found' })
  const session = context.labels.find(label => label.externalId === body.sessionLabelId)
  if (!session) throw createError({ statusCode: 404, statusMessage: 'Session label not found' })

  const now = new Date()
  const seasonYear = context.seasonYear
  const sessions = detectSessions(context.submissions, context.labels, context.config.sessionLabelPattern)
    .filter(entry => entry.count > 0)
    .sort((a, b) => (resolveSessionDate(a.name, now, seasonYear)?.getTime() || 0) - (resolveSessionDate(b.name, now, seasonYear)?.getTime() || 0))
  const index = sessions.findIndex(entry => entry.labelId === body.sessionLabelId)
  const next = index >= 0 ? sessions[index + 1] : undefined
  if (!next) {
    throw createError({ statusCode: 400, statusMessage: 'No later HSPT session exists to reschedule into' })
  }

  const detection = detectRescheduleCandidates(context, body.sessionLabelId)
  if (detection.missing.length) {
    throw createError({
      statusCode: 400,
      statusMessage: `Missing Submittable labels: ${detection.missing.join(', ')}. Create them in Submittable and run metadata sync first.`
    })
  }

  const rescheduling = detection.candidates.map(submission => ({
    submissionId: submission.submissionId,
    submissionIdInt: submission.submissionIdInt,
    fullName: String(submission.mappedFields?.FullName ?? `${submission.mappedFields?.FirstName ?? ''} ${submission.mappedFields?.LastName ?? ''}`).trim()
  }))

  if (body.dryRun) {
    return {
      pastSession: { labelId: session.externalId, name: session.name, date: formatSessionDateLong(session.name, now, seasonYear) },
      nextSession: { labelId: next.labelId, name: next.name, date: formatSessionDateLong(next.name, now, seasonYear) },
      totalMembers: rescheduling.length + detection.takenCount,
      alreadyTaken: detection.takenCount,
      rescheduling
    }
  }

  const job = await createJob('exam_schedule_reschedule', body.cycleId, user.email, {
    sessionLabelId: body.sessionLabelId,
    sessionName: session.name,
    nextSessionLabelId: next.labelId,
    nextSessionName: next.name
  })

  return { jobId: String(job._id), rescheduling: rescheduling.length, nextSession: next.name }
})
