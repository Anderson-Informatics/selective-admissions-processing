import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'
import { SubmissionModel } from '~~/server/models/Submission'
import { GpaRecordModel } from '~~/server/models/GpaRecord'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const id = getRouterParam(event, 'id')
  const run = await GpaDocumentRunModel.findById(id).lean()
  if (!run) throw createError({ statusCode: 404, statusMessage: 'GPA document run not found' })

  const [submission, gpa, revisions] = await Promise.all([
    SubmissionModel.findOne({ cycleId: run.cycleId, submissionId: run.submissionId })
      .select('submissionIdInt mappedFields.FullName mappedFields.FirstName mappedFields.LastName gpaStatus status currentStageId applicationId labelIds').lean(),
    GpaRecordModel.findOne({ cycleId: run.cycleId, submissionId: run.submissionId })
      .select('resolvedCumulativeGpa resolvedSource gpaMultiplier gpaScore files').lean(),
    GpaDocumentRunModel.find({ cycleId: run.cycleId, submissionId: run.submissionId })
      .select('revision state createdAt decisions').sort({ revision: -1 }).limit(20).lean()
  ])
  return { run, submission, gpa, revisions }
})
