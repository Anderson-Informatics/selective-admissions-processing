import { ApplicationModel } from '../../models/Application'
import { SubmissionModel } from '../../models/Submission'
import { compileApplicationScores, computePercentiles, normalizeScoringConfig } from '../../utils/scoreCompilation'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)
  const body = await readBody(event)
  const { cycleId, applicationId } = body as { cycleId?: string, applicationId?: string }
  if (!cycleId || !applicationId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId and applicationId are required' })
  }

  const application = await ApplicationModel.findById(applicationId).lean()
  if (!application || application.cycleId !== cycleId) {
    throw createError({ statusCode: 404, statusMessage: 'Application not found for this cycle' })
  }

  const config = normalizeScoringConfig(application.scoring)
  const output = await compileApplicationScores({ cycleId, applicationId, config, application })
  const percentiles = computePercentiles(output.records)

  const submissions = await SubmissionModel.find({ cycleId, applicationId })
    .select('submissionId submissionIdInt currentStageId currentStageName mappedFields.FullName mappedFields.FirstName mappedFields.LastName')
    .lean()
  const submissionById = new Map(submissions.map(submission => [submission.submissionId, submission]))

  return {
    applicationId,
    applicationName: application.name,
    placementPathway: application.placementPathway ?? null,
    supportingComponents: config.components,
    summary: output.summary,
    records: output.records.map(item => ({
      ...item.record,
      applicantName: String(submissionById.get(item.submissionId)?.mappedFields?.FullName
        || `${submissionById.get(item.submissionId)?.mappedFields?.FirstName || ''} ${submissionById.get(item.submissionId)?.mappedFields?.LastName || ''}`.trim()
        || item.submissionId),
      submissionIdInt: submissionById.get(item.submissionId)?.submissionIdInt,
      currentStageId: submissionById.get(item.submissionId)?.currentStageId,
      currentStageName: submissionById.get(item.submissionId)?.currentStageName,
      percentiles: percentiles.get(item.submissionId) || {}
    }))
  }
})
