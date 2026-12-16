import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'

const STATUSES = new Set(['ready_for_calculation', 'incomplete', 'document_errors'])

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)
  const { cycleId, status = '', assessment = '', search = '', page = '1', limit = '50', history = '' } = getQuery(event) as Record<string, string>
  if (!cycleId) throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  const pageNum = Math.max(1, parseInt(page, 10) || 1)
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50))
  const base = { cycleId, ...(history === 'true' ? {} : { state: { $ne: 'stale' } }) }
  const filter: Record<string, unknown> = { ...base }
  const selectedStatus = status || assessment
  if (STATUSES.has(selectedStatus)) filter['completion.estimatedStatus'] = selectedStatus
  const term = search.trim().slice(0, 100)
  if (term) {
    filter.$or = [
      { 'completion.studentName': { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      { 'extraction.studentName': { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      ...(/^\d+$/.test(term) ? [{ submissionIdInt: Number(term) }] : [])
    ]
  }
  const [records, total, counts] = await Promise.all([
    GpaDocumentRunModel.find(filter)
      .select('submissionId submissionIdInt applicationId state completion revision extraction issues createdAt updatedAt')
      .sort({ updatedAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum).lean(),
    GpaDocumentRunModel.countDocuments(filter),
    GpaDocumentRunModel.aggregate([{ $match: base }, { $group: { _id: '$completion.estimatedStatus', count: { $sum: 1 } } }])
  ])
  return {
    records,
    total, page: pageNum, limit: limitNum,
    counts: Object.fromEntries(counts.filter(c => c._id).map(c => [c._id, c.count]))
  }
})
