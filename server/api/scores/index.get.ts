import { ApplicationModel } from '../../models/Application'
import { ScoreRecordModel } from '../../models/ScoreRecord'
import { SubmissionModel } from '../../models/Submission'
import { normalizeScoringConfig } from '../../utils/scoreCompilation'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)
  const { cycleId, applicationId } = getQuery(event) as { cycleId?: string, applicationId?: string }
  if (!cycleId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })
  }

  const filter: Record<string, unknown> = { cycleId }
  if (applicationId) filter.applicationId = applicationId
  const withdrawnIds = await SubmissionModel.distinct('submissionId', { cycleId, status: /^withdrawn$/i })
  if (withdrawnIds.length) filter.submissionId = { $nin: withdrawnIds }
  const [records, application, submissions] = await Promise.all([
    ScoreRecordModel.find(filter).sort({ applicationId: 1, submissionId: 1 }).limit(10000).lean(),
    applicationId ? ApplicationModel.findById(applicationId).lean() : Promise.resolve(null),
    SubmissionModel.find({ cycleId, ...(applicationId ? { applicationId } : {}) })
      .select('submissionId submissionIdInt currentStageId currentStageName mappedFields.FullName mappedFields.FirstName mappedFields.LastName')
      .lean()
  ])
  const submissionById = new Map(submissions.map(submission => [submission.submissionId, submission]))
  const rows = records.map(record => ({
    ...record,
    applicantName: String(submissionById.get(record.submissionId)?.mappedFields?.FullName
      || `${submissionById.get(record.submissionId)?.mappedFields?.FirstName || ''} ${submissionById.get(record.submissionId)?.mappedFields?.LastName || ''}`.trim()
      || record.submissionId),
    submissionIdInt: submissionById.get(record.submissionId)?.submissionIdInt,
    currentStageId: submissionById.get(record.submissionId)?.currentStageId,
    currentStageName: submissionById.get(record.submissionId)?.currentStageName
  }))
  const config = normalizeScoringConfig(application?.scoring)
  return {
    applicationId,
    applicationName: application?.name || 'All applications',
    placementPathway: application?.placementPathway ?? rows[0]?.placementPathway ?? null,
    supportingComponents: rows[0]?.supportingComponents || config.components,
    summary: {
      submissions: rows.length,
      compiled: rows.length,
      ready: rows.filter(record => record.inputsComplete).length,
      missingExam: rows.filter(record => record.missingInputs?.includes('exam')).length,
      missingGpa: rows.filter(record => record.missingInputs?.includes('gpa')).length,
      missingEssay: rows.filter(record => record.missingInputs?.includes('essay')).length
    },
    records: rows
  }
})
