import { HSPTResultModel } from '~~/server/models/HSPTResult'
import { SubmissionModel } from '~~/server/models/Submission'
import { parseDate, scoreResultAgainstCandidate } from '~~/server/utils/hspt'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const { cycleId, forSubmission, q, limit } = getQuery(event) as {
    cycleId?: string
    forSubmission?: string
    q?: string
    limit?: string
  }

  if (!cycleId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  }

  const filter: Record<string, unknown> = {
    cycleId,
    status: 'unlinked',
    $or: [{ linkedSubmissionId: { $exists: false } }, { linkedSubmissionId: null }]
  }

  const search = q?.trim()
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(escaped, 'i')
    filter.$and = [{
      $or: [
        { firstName: pattern },
        { lastName: pattern },
        { birth: pattern },
        { optCd: pattern }
      ]
    }]
  }

  const pageSize = Math.min(100, Math.max(1, Number(limit) || 50))

  let candidate: { firstName: string, lastName: string, birthKey: string } | undefined
  if (forSubmission) {
    const submission = await SubmissionModel.findOne({ submissionId: forSubmission })
      .select('mappedFields.FirstName mappedFields.LastName mappedFields.DOB').lean()
    if (submission) {
      const mapped = submission.mappedFields || {}
      candidate = {
        firstName: String(mapped.FirstName || ''),
        lastName: String(mapped.LastName || ''),
        birthKey: parseDate(String(mapped.DOB || '')).key
      }
    }
  }

  const query = HSPTResultModel.find(filter)
    .select('firstName lastName birth optCd overall resultId testCenter batch')
    .limit(candidate ? 1000 : pageSize)
  if (!candidate) query.sort({ lastName: 1, firstName: 1 })
  const results = await query.lean()

  const scored = results.map((result) => {
    const match = candidate ? scoreResultAgainstCandidate(result, candidate) : null
    return {
      _id: String(result._id),
      resultId: result.resultId,
      firstName: result.firstName,
      lastName: result.lastName,
      birth: result.birth,
      optCd: result.optCd,
      testCenter: result.testCenter,
      batch: result.batch,
      overall: result.overall,
      score: match?.score ?? null,
      matchType: match?.matchType ?? null
    }
  })

  if (candidate) {
    scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.lastName.localeCompare(b.lastName))
    scored.splice(pageSize)
  }

  return scored
})
