import { ApplicationModel } from '~~/server/models/Application'
import { HSPTResultModel } from '~~/server/models/HSPTResult'
import { SubmissionModel } from '~~/server/models/Submission'
import { isExamHsApplicationName } from '~~/server/utils/examApplications'
import { parseDate, scoreResultAgainstCandidate } from '~~/server/utils/hspt'
import { activeSubmissionFilter } from '~~/server/utils/submissionStatus'

const DPSCD_YES = { 'mappedFields.DPSCD': /^yes$/i }
const HAS_STUDENT_NUMBER = { 'mappedFields.StudentNumber': { $exists: true, $nin: [null, ''] } }

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const {
    cycleId,
    linked,
    dpscd,
    applicationId,
    q,
    page,
    limit,
    sort,
    order
  } = getQuery(event) as {
    cycleId?: string
    linked?: string
    dpscd?: string
    applicationId?: string
    q?: string
    page?: string
    limit?: string
    sort?: string
    order?: string
  }

  if (!cycleId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  }

  const applications = (await ApplicationModel.find({ cycleId }).select('name').lean())
    .filter(application => isExamHsApplicationName(application.name))
  const applicationIds = applications.map(application => String(application._id))

  if (!applicationIds.length) {
    return { submissions: [], total: 0, applications: [], page: 1, limit: Number(limit) || 25 }
  }

  const filter: Record<string, unknown> = {
    cycleId,
    applicationId: applicationId && applicationIds.includes(applicationId) ? applicationId : { $in: applicationIds },
    ...activeSubmissionFilter()
  }

  if (linked === 'yes') {
    filter.hsptResultId = { $exists: true, $nin: [null, ''] }
  } else if (linked === 'no') {
    filter.$or = [{ hsptResultId: { $exists: false } }, { hsptResultId: null }, { hsptResultId: '' }]
  }

  if (dpscd === 'yes') {
    Object.assign(filter, DPSCD_YES, HAS_STUDENT_NUMBER)
  } else if (dpscd === 'no') {
    filter.$nor = [{ ...DPSCD_YES, ...HAS_STUDENT_NUMBER }]
  }

  const search = q?.trim()
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(escaped, 'i')
    const conditions: Record<string, unknown>[] = [
      { 'mappedFields.FullName': pattern },
      { 'mappedFields.FirstName': pattern },
      { 'mappedFields.LastName': pattern },
      { 'mappedFields.StudentNumber': pattern },
      { submissionId: pattern }
    ]
    if (/^\d+$/.test(search)) conditions.push({ submissionIdInt: Number(search) })
    filter.$and = [...(filter.$and as unknown[] || []), { $or: conditions }]
  }

  const pageNumber = Math.max(1, Number(page) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 25))

  const sortFields: Record<string, string> = {
    submissionIdInt: 'submissionIdInt',
    fullName: 'mappedFields.FullName',
    dob: 'mappedFields.DOB',
    studentNumber: 'mappedFields.StudentNumber',
    dpscd: 'mappedFields.DPSCD'
  }
  const sortField = (sort && Object.hasOwn(sortFields, sort) ? sortFields[sort] : undefined) || 'mappedFields.FullName'
  const sortSpec: Record<string, 1 | -1> = { [sortField]: order === 'desc' ? -1 : 1 }
  if (sortField !== 'mappedFields.FullName') sortSpec['mappedFields.FullName'] = 1
  sortSpec._id = 1

  const [submissions, total] = await Promise.all([
    SubmissionModel.find(filter)
      .select('submissionId submissionIdInt applicationId status mappedFields.FullName mappedFields.FirstName mappedFields.LastName mappedFields.DOB mappedFields.DPSCD mappedFields.StudentNumber hsptResultId hsptMatchType')
      .sort(sortSpec)
      .skip((pageNumber - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    SubmissionModel.countDocuments(filter)
  ])

  const hsptIds = [...new Set(submissions.map(s => s.hsptResultId).filter((id): id is string => !!id))]
  const hsptResults = hsptIds.length
    ? await HSPTResultModel.find({ _id: { $in: hsptIds } })
        .select('firstName lastName birth overall resultId status matchType').lean()
    : []
  const unlinkedResults = submissions.some(submission => !submission.hsptResultId)
    ? await HSPTResultModel.find({
        cycleId,
        status: 'unlinked',
        $or: [{ linkedSubmissionId: { $exists: false } }, { linkedSubmissionId: null }]
      }).select('firstName lastName birth').limit(1000).lean()
    : []
  const hsptById = new Map(hsptResults.map(result => [String(result._id), result]))
  const applicationNameById = new Map(applications.map(application => [String(application._id), application.name]))

  return {
    submissions: submissions.map((submission) => {
      const mapped = submission.mappedFields || {}
      const studentNumber = String(mapped.StudentNumber || '').trim()
      const candidate = {
        firstName: String(mapped.FirstName || ''),
        lastName: String(mapped.LastName || ''),
        birthKey: parseDate(String(mapped.DOB || '')).key
      }
      const hasSuggestedMatch = !submission.hsptResultId
        && unlinkedResults.some(result => scoreResultAgainstCandidate(result, candidate) !== null)
      return {
        submissionId: submission.submissionId,
        submissionIdInt: submission.submissionIdInt,
        applicationId: submission.applicationId,
        applicationName: applicationNameById.get(submission.applicationId) || '',
        status: submission.status,
        fullName: String(mapped.FullName || submission.submissionId),
        firstName: String(mapped.FirstName || ''),
        lastName: String(mapped.LastName || ''),
        dob: String(mapped.DOB || ''),
        dpscdField: String(mapped.DPSCD || ''),
        studentNumber,
        dpscd: /^yes$/i.test(String(mapped.DPSCD || '').trim()) && !!studentNumber,
        hsptResultId: submission.hsptResultId,
        hsptMatchType: submission.hsptMatchType,
        hasSuggestedMatch,
        hspt: submission.hsptResultId ? hsptById.get(submission.hsptResultId) : undefined
      }
    }),
    total,
    applications: applications.map(application => ({ _id: String(application._id), name: application.name })),
    page: pageNumber,
    limit: pageSize
  }
})
