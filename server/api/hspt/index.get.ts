import { HSPTResultModel } from '~~/server/models/HSPTResult'
import { SubmissionModel } from '~~/server/models/Submission'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const {
    cycleId,
    status,
    needsReview,
    q,
    page,
    limit,
    sort,
    order,
    matchType,
    batch
  } = getQuery(event) as {
    cycleId?: string
    status?: string
    needsReview?: string
    q?: string
    page?: string
    limit?: string
    sort?: string
    order?: string
    matchType?: string
    batch?: string
  }

  if (!cycleId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  }

  const filter: Record<string, unknown> = { cycleId }
  if (needsReview === 'true') {
    filter.status = 'unlinked'
    filter.linkedSubmissionId = { $exists: true, $ne: null }
    filter.matchScore = { $lt: 1 }
  } else if (status) {
    filter.status = status
  }
  if (q?.trim()) {
    const pattern = new RegExp(q.trim(), 'i')
    filter.$or = [
      { firstName: pattern },
      { lastName: pattern },
      { birth: pattern },
      { optCd: pattern }
    ]
  }
  if (matchType?.trim()) {
    filter.matchType = matchType.trim()
  }
  if (batch?.trim()) {
    filter.batch = batch.trim()
  }

  const pageNumber = Math.max(1, Number(page) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 25))

  const sortFields = new Set(['resultId', 'lastName', 'firstName', 'birth', 'optCd', 'batch', 'overall', 'matchScore', 'status'])
  const field = sort && sortFields.has(sort) ? sort : 'lastName'
  const direction = order === 'desc' ? -1 : 1
  const sortSpec: Record<string, 1 | -1> = { [field]: direction }
  if (field !== 'lastName') sortSpec.lastName = 1
  if (field !== 'firstName') sortSpec.firstName = 1
  sortSpec._id = 1

  const resultQuery = field === 'matchScore'
    ? HSPTResultModel.aggregate([
        { $match: filter },
        { $set: { _noScore: { $eq: [{ $ifNull: ['$matchScore', null] }, null] } } },
        { $sort: { _noScore: 1, matchScore: direction, lastName: 1, firstName: 1, _id: 1 } },
        { $skip: (pageNumber - 1) * pageSize },
        { $limit: pageSize },
        { $unset: '_noScore' }
      ])
    : HSPTResultModel.find(filter)
        .sort(sortSpec)
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean()

  const [results, total, matchTypes, batches] = await Promise.all([
    resultQuery,
    HSPTResultModel.countDocuments(filter),
    HSPTResultModel.distinct('matchType', { cycleId, matchType: { $exists: true, $nin: [null, ''] } }),
    HSPTResultModel.distinct('batch', { cycleId, batch: { $exists: true, $nin: [null, ''] } })
  ])

  const submissionIds = [...new Set(results.map(r => r.linkedSubmissionId).filter((id): id is string => !!id))]
  const submissions = await SubmissionModel.find({
    submissionId: { $in: submissionIds }
  }).select('submissionId submissionIdInt mappedFields').lean()
  const submissionById = new Map(submissions.map(s => [s.submissionId, s]))

  const resultsWithSubmissions = results.map(r => ({
    ...r,
    submission: r.linkedSubmissionId ? submissionById.get(r.linkedSubmissionId) : undefined
  }))

  return {
    results: resultsWithSubmissions,
    total,
    matchTypes: matchTypes.filter((t): t is string => typeof t === 'string' && !!t).sort(),
    batches: batches.filter((b): b is string => typeof b === 'string' && !!b).sort(),
    page: pageNumber,
    limit: pageSize
  }
})
