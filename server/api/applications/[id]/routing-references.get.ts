import { ApplicationModel } from '~~/server/models/Application'
import { FieldMappingModel } from '~~/server/models/FieldMapping'
import { MetadataModel } from '~~/server/models/Metadata'
import { ReviewStageModel } from '~~/server/models/ReviewStage'
import { SchoolModel } from '~~/server/models/School'
import { buildFormFieldOptions } from '~~/server/utils/mergeFields'
import { REPRESENTATIVE_GROUPS } from '../../../../shared/representativeGroups'

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)
  const applicationId = getRouterParam(event, 'id')
  if (!applicationId) throw createError({ statusCode: 400, statusMessage: 'Application ID is required' })

  const application = await ApplicationModel.findById(applicationId).lean()
  if (!application) throw createError({ statusCode: 404, statusMessage: 'Application not found' })
  const [stages, mappings, labels, team, forms, schools, project] = await Promise.all([
    ReviewStageModel.find({ applicationId }).sort({ order: 1 }).lean(),
    FieldMappingModel.find({ cycleId: application.cycleId }).select('formId fieldId label canonicalName').lean(),
    MetadataModel.find({ type: 'label' }).sort({ name: 1 }).lean(),
    MetadataModel.find({ type: 'team' }).sort({ name: 1 }).lean(),
    MetadataModel.find({ type: 'form' }).lean(),
    SchoolModel.find({ active: true }).sort({ name: 1 }).lean(),
    MetadataModel.findOne({ type: 'project', externalId: application.projectId }).lean()
  ])

  const localStageIds = new Set(stages.map(stage => stage.stageId))
  const remoteStages = Array.isArray((project?.data as { reviewStages?: unknown[] } | undefined)?.reviewStages)
    ? (project!.data as { reviewStages: Array<{ reviewStageId?: string, stageName?: string, type?: string, formId?: string, stageOrder?: number }> }).reviewStages
    : []
  const unusedStages = remoteStages
    .map((stage, index) => ({
      stageId: stage.reviewStageId,
      name: stage.stageName || '',
      type: stage.type || 'custom_review',
      formId: stage.formId,
      order: typeof stage.stageOrder === 'number' ? stage.stageOrder : index
    }))
    .filter((stage): stage is typeof stage & { stageId: string } => typeof stage.stageId === 'string' && !localStageIds.has(stage.stageId))

  const formIds = new Set(stages.map(stage => stage.formId).filter(Boolean))
  if (application.initialFormId) formIds.add(application.initialFormId)
  const canonicalFields = [...new Set(mappings.filter(mapping => formIds.has(mapping.formId)).map(mapping => mapping.canonicalName).filter(Boolean))].sort()
  const reviewFields = stages.map(stage => ({
    stageId: stage.stageId,
    stageName: stage.name,
    fields: buildFormFieldOptions(stage.formId, mappings, forms)
  }))

  return {
    stages: stages.map(stage => ({ value: stage.stageId, label: stage.name, order: stage.order, role: stage.role })),
    fields: canonicalFields.map(field => ({ value: field, label: field })),
    reviewFields,
    unusedStages,
    rounds: (application.rounds || []).map(round => ({ value: round.key, label: round.name })),
    labels: labels.map(label => ({ value: label.externalId, label: label.name })),
    users: team.map(member => ({ value: member.externalId, label: member.name })),
    schools: schools.map(school => ({ value: String(school._id), label: school.name })),
    groups: REPRESENTATIVE_GROUPS.map(group => ({ value: group.value, label: group.label }))
  }
})
