import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'
import { GpaRecordModel } from '~~/server/models/GpaRecord'
import { ApplicationModel } from '~~/server/models/Application'
import { getGpaDocumentsPolicy, partialFilesMultiplier } from '~~/server/utils/gpaDocumentPolicy'
import { refreshReviewCompletion } from '~~/server/utils/reviewCompletionRefresh'
import { createJob } from '~~/server/utils/jobs'

export default defineEventHandler(async (event) => {
  await connectDb()
  const user = await requireAuth(event)
  const id = getRouterParam(event, 'id')
  const body = await readBody(event)
  const action = body?.action
  if (!['accept', 'reject', 'retry'].includes(action)) {
    throw createError({ statusCode: 400, statusMessage: 'action must be accept, reject, or retry' })
  }
  const rationale = typeof body?.rationale === 'string' ? body.rationale.slice(0, 1000) : undefined
  const correctedGpa = typeof body?.correctedGpa === 'number' && Number.isFinite(body.correctedGpa) && body.correctedGpa >= 0 && body.correctedGpa <= 4.3
    ? body.correctedGpa
    : undefined

  const run = await GpaDocumentRunModel.findById(id)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'GPA document run not found' })
  if (run.state === 'stale') throw createError({ statusCode: 409, statusMessage: 'This revision is stale; review the latest revision' })

  if (action === 'retry') {
    const job = await createJob('gpa_documents_process', run.cycleId, user.email, { submissionIds: [run.submissionId] })
    run.state = 'stale'
    run.decisions.push({ action: 'retry', actor: user.email, rationale, at: new Date() })
    await run.save()
    return { status: 'queued', jobId: String(job._id) }
  }

  if (action === 'reject') {
    run.state = 'rejected'
    run.decisions.push({ action: 'reject', actor: user.email, rationale, at: new Date() })
    await run.save()
    await GpaRecordModel.updateOne(
      { cycleId: run.cycleId, submissionId: run.submissionId },
      { $unset: { files: 1 } }
    )
    return { status: 'rejected' }
  }

  // accept
  const application = await ApplicationModel.findById(run.applicationId).select('scoring').lean()
  const policy = getGpaDocumentsPolicy(application?.scoring)
  const core = run.results.find(r => r.scope === 'core')
  const cumulativeGpa = correctedGpa ?? core?.value
  if (typeof cumulativeGpa !== 'number' || !Number.isFinite(cumulativeGpa)) {
    throw createError({ statusCode: 400, statusMessage: 'No usable GPA value to accept; supply correctedGpa' })
  }
  const complete = Boolean(core?.complete)
  const multiplier = complete ? 1 : partialFilesMultiplier(core?.coverageYears ?? 0, policy)

  run.state = 'accepted'
  run.decisions.push({ action: correctedGpa != null ? 'correct' : 'accept', actor: user.email, rationale, at: new Date() })
  await run.save()

  await GpaRecordModel.updateOne(
    { cycleId: run.cycleId, submissionId: run.submissionId },
    {
      $setOnInsert: { cycleId: run.cycleId, submissionId: run.submissionId },
      $set: {
        files: {
          runId: String(run._id),
          revision: run.revision,
          cumulativeGpa,
          method: core?.method,
          scope: 'core',
          complete,
          multiplier,
          acceptedAt: new Date(),
          acceptedBy: user.email
        }
      }
    },
    { upsert: true }
  )

  await refreshReviewCompletion({ cycleId: run.cycleId, applicationId: run.applicationId })
  return { status: 'accepted', cumulativeGpa, complete, multiplier }
})
