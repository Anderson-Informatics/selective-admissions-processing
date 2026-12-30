import { ApplicationModel } from '../../../../models/Application'
import { MetadataModel } from '../../../../models/Metadata'
import { ReviewStageModel } from '../../../../models/ReviewStage'
import { defaultRoutingConfig, reviewStageRoleSchema } from '../../../../utils/routingConfig'
import { recordConfigAudit } from '../../../../utils/configAudit'
import type { SubmittableReviewStage } from '../../../../utils/submittable'

export default defineEventHandler(async (event) => {
  await connectDb()
  const user = await requireAuth(event)
  const applicationId = getRouterParam(event, 'id')
  const body = await readBody<{ stageId?: string, role?: string, order?: number }>(event)
  if (!applicationId || typeof body?.stageId !== 'string' || !body.stageId.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'Application ID and stageId are required' })
  }

  const application = await ApplicationModel.findById(applicationId).lean()
  if (!application) throw createError({ statusCode: 404, statusMessage: 'Application not found' })

  const project = await MetadataModel.findOne({ type: 'project', externalId: application.projectId }).lean()
  const remoteStages = (project?.data as { reviewStages?: SubmittableReviewStage[] } | undefined)?.reviewStages
  const remoteIndex = Array.isArray(remoteStages)
    ? remoteStages.findIndex(stage => stage.reviewStageId === body.stageId)
    : -1
  const remote = remoteIndex >= 0 ? remoteStages?.[remoteIndex] : undefined
  if (!remote) {
    throw createError({ statusCode: 400, statusMessage: 'Stage not found on the remote project — run metadata sync' })
  }

  const existing = await ReviewStageModel.findOne({ applicationId, stageId: body.stageId }).lean()
  if (existing) throw createError({ statusCode: 409, statusMessage: 'Stage already exists in this application' })

  const role = reviewStageRoleSchema.safeParse(body.role || 'work')
  if (!role.success) throw createError({ statusCode: 400, statusMessage: 'Invalid stage role' })

  const stage = await ReviewStageModel.create({
    cycleId: application.cycleId,
    applicationId,
    projectId: application.projectId,
    stageId: remote.reviewStageId,
    name: remote.stageName,
    type: remote.type || 'custom_review',
    formId: remote.formId,
    order: typeof body.order === 'number' ? body.order : (typeof remote.stageOrder === 'number' ? remote.stageOrder : remoteIndex),
    role: role.data,
    routing: defaultRoutingConfig,
    routingDraft: defaultRoutingConfig,
    routingDraftUpdatedAt: new Date(),
    routingDraftVersion: 1
  })

  await recordConfigAudit({
    actor: user.email,
    cycleId: application.cycleId,
    applicationId,
    entityId: applicationId,
    before: {},
    after: { stage: stage.toObject() }
  })

  return stage.toObject()
})
