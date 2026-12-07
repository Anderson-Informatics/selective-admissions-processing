import { CycleModel } from '../../models/Cycle'
import { MetadataModel } from '../../models/Metadata'
import { SubmissionModel } from '../../models/Submission'
import { createJob } from '../../utils/jobs'
import { convertSubmissionIdsToInts } from '../../utils/submittable'

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  await connectDb()
  const body = await readBody<{ ids?: unknown, labelIds?: unknown, action?: unknown }>(event)
  const ids = Array.isArray(body.ids) ? body.ids : []
  const labelIds = Array.isArray(body.labelIds) ? body.labelIds : []
  const action = body.action === 'remove' ? 'remove' : 'add'
  if (!ids.length || !ids.every(id => typeof id === 'string' && id.trim())
    || !labelIds.length || !labelIds.every(id => typeof id === 'string' && id.trim())
    || (body.action != null && body.action !== 'add' && body.action !== 'remove')) {
    throw createError({ statusCode: 400, statusMessage: 'A non-empty list of submission IDs, at least one label, and a valid action are required' })
  }

  const knownLabels = new Set(
    (await MetadataModel.find({ type: 'label', externalId: { $in: labelIds } }).select('externalId').lean())
      .map(label => label.externalId)
  )
  const unknownLabels = labelIds.filter(id => !knownLabels.has(id))
  if (unknownLabels.length) {
    throw createError({ statusCode: 400, statusMessage: `Unknown labels: ${unknownLabels.join(', ')}. Run metadata sync first.` })
  }

  const tokens = [...new Set(ids.map(id => id.trim()))]
  const numeric = tokens.filter(token => /^\d+$/.test(token))
  const resolved = new Set(tokens.filter(token => !/^\d+$/.test(token)))
  const unknown: string[] = []

  if (numeric.length) {
    const ints = numeric.map(Number)
    const matches = await SubmissionModel.find({ submissionIdInt: { $in: ints } }).select('submissionId submissionIdInt').lean()
    const byInt = new Map(matches.map(match => [match.submissionIdInt!, match.submissionId]))
    const missing = ints.filter(int => !byInt.has(int))
    if (missing.length) {
      const converted = await convertSubmissionIdsToInts(missing).catch(() => new Map<number, string>())
      for (const [int, submissionId] of converted) byInt.set(int, submissionId)
    }
    for (const int of ints) {
      const submissionId = byInt.get(int)
      if (submissionId) resolved.add(submissionId)
      else unknown.push(String(int))
    }
  }

  if (!resolved.size) {
    throw createError({ statusCode: 400, statusMessage: `None of the ${tokens.length} submission IDs could be resolved` })
  }

  const cycle = await CycleModel.findOne({ active: true }).select('_id').lean()
    || await CycleModel.findOne().sort({ createdAt: -1 }).select('_id').lean()
  if (!cycle) throw createError({ statusCode: 500, statusMessage: 'No admission cycle exists to record the job against' })

  const job = await createJob('bulk_label_apply', String(cycle._id), user.email, {
    action,
    submissionIds: [...resolved],
    labelIds
  })

  return { jobId: String(job._id), resolved: resolved.size, unknown }
})
