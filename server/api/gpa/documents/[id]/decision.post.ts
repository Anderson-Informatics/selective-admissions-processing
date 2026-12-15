import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'
import { createJob } from '~~/server/utils/jobs'

export default defineEventHandler(async (event) => {
  await connectDb()
  const user = await requireAuth(event)
  const id = getRouterParam(event, 'id')
  const body = await readBody(event)
  const action = body?.action
  if (!['note', 'retry'].includes(action) || body?.correctedGpa != null) {
    throw createError({ statusCode: 400, statusMessage: 'Only advisory notes and retry are supported' })
  }
  const rationale = typeof body?.rationale === 'string' ? body.rationale.trim().slice(0, 1000) : ''
  if (action === 'note' && !rationale) throw createError({ statusCode: 400, statusMessage: 'A note is required' })
  const run = await GpaDocumentRunModel.findById(id)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'GPA document run not found' })
  if (run.state === 'stale') throw createError({ statusCode: 409, statusMessage: 'This revision is stale; review the latest revision' })

  const job = action === 'retry'
    ? await createJob('gpa_documents_process', run.cycleId, user.email, { submissionIds: [run.submissionId] })
    : undefined
  run.decisions.push({ action, actor: user.email, rationale, at: new Date() })
  await run.save()
  return { status: job ? 'queued' : 'noted', jobId: job ? String(job._id) : undefined }
})
