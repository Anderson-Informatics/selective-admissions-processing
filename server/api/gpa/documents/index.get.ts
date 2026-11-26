import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'

const STATES = new Set(['proposed', 'accepted', 'rejected', 'needs_review', 'stale', 'error', 'processing'])

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const { cycleId, state = '', search = '', page = '1', limit = '50' } = getQuery(event) as Record<string, string>
  if (!cycleId) throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })

  const pageNum = Math.max(1, parseInt(page, 10) || 1)
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50))
  const filter: Record<string, unknown> = { cycleId }
  if (state && STATES.has(state)) filter.state = state
  const term = search.trim().slice(0, 100)
  if (term) {
    filter.$or = [
      { 'extraction.studentName': { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      ...(/^\d+$/.test(term) ? [{ submissionIdInt: Number(term) }] : [])
    ]
  }

  const [records, total, counts] = await Promise.all([
    GpaDocumentRunModel.find(filter)
      .select('submissionId submissionIdInt state revision extraction.studentName extraction.schoolName results issues.code issues.severity createdAt updatedAt')
      .sort({ updatedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    GpaDocumentRunModel.countDocuments(filter),
    GpaDocumentRunModel.aggregate([{ $match: { cycleId } }, { $group: { _id: '$state', count: { $sum: 1 } } }])
  ])
  return {
    records,
    total,
    page: pageNum,
    limit: limitNum,
    counts: Object.fromEntries(counts.map(c => [c._id, c.count]))
  }
})
