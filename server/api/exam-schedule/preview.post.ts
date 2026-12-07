import { EXAM_LOCATIONS, formatSessionDateLong, groupLabelNames, isExamLocation, type ExamLocation } from '~~/server/utils/examScheduling'
import { computeSessionAssignment, loadExamScheduleContext, resolveGroupLabelIds } from '~~/server/utils/examSchedulingRun'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  await connectDb()
  const body = await readBody<{ cycleId?: string, sessionLabelId?: string, location?: string }>(event)
  if (!body.cycleId || !body.sessionLabelId) {
    throw createError({ statusCode: 400, statusMessage: 'cycleId and sessionLabelId are required' })
  }
  const location: ExamLocation = isExamLocation(body.location) ? body.location : 'king'

  const context = await loadExamScheduleContext(body.cycleId)
  if (!context) throw createError({ statusCode: 404, statusMessage: 'Cycle not found' })
  const session = context.labels.find(label => label.externalId === body.sessionLabelId)
  if (!session) throw createError({ statusCode: 404, statusMessage: 'Session label not found' })

  const result = await computeSessionAssignment(context, body.sessionLabelId, [], location)
  const usedGroupKeys = Object.keys(result.groups).filter(key => result.groups[key]!.length > 0)
  const { missing } = resolveGroupLabelIds(context, usedGroupKeys, location)

  const locationGroups = context.config.groups[location] || {}
  const rows = EXAM_LOCATIONS[location].groupDefs
    .filter(def => (result.groups[def.key] || []).length > 0 || def.schedulable)
    .map((def) => {
      const bounds = locationGroups[def.key] || { min: 0, max: 0 }
      const count = (result.groups[def.key] || []).length
      return {
        key: def.key,
        name: def.name,
        entrance: def.entrance,
        arrivalTime: def.arrivalTime,
        labelNames: groupLabelNames(def, context.config),
        min: def.schedulable ? bounds.min : null,
        max: def.schedulable ? bounds.max : null,
        note: bounds.note || '',
        count,
        submissionIds: result.groups[def.key] || [],
        underMin: def.schedulable === true && count < bounds.min,
        overMax: def.schedulable === true && count > bounds.max
      }
    })

  return {
    session: { labelId: session.externalId, name: session.name, date: formatSessionDateLong(session.name, undefined, context.seasonYear) },
    rows,
    assignments: result.assignments,
    diagnostics: result.diagnostics,
    missingLabels: missing,
    members: result.members,
    blockers: result.unassignedIds.map(id => result.members[id]!),
    reviewWarnings: Object.values(result.members).filter(member => member.missingRequiredReviews.length > 0),
    assignedCount: Object.keys(result.assignments).length,
    unassignedCount: result.unassignedIds.length
  }
})
