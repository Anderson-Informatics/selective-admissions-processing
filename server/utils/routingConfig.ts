import { z } from 'zod'
import { normalizeConditionGroup } from '../../shared/routingConditions'

export const reviewStageRoleSchema = z.enum(['initial', 'work', 'hold', 'final'])

// The recursive schema requires a broad intermediate type before inference.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const conditionGroupSchema: z.ZodType<any> = z.lazy(() => z.preprocess(
  normalizeConditionGroup,
  z.object({
    operator: z.enum(['and', 'or']),
    conditions: z.array(z.union([conditionSchema, conditionGroupSchema]))
  }).strict()
))

const conditionSchema = z.object({
  kind: z.enum([
    'field', 'label', 'reviewField', 'reviewScore', 'reviewCount',
    'reviewSpread', 'hsptLinked', 'gpaRecord', 'gpaStatus',
    'mappedInitialForm', 'pipelinePrerequisitesComplete', 'cycleRound',
    'schoolSelected'
  ]),
  name: z.string().optional(),
  field: z.string().optional(),
  stageId: z.string().optional(),
  schoolId: z.string().optional(),
  stageIds: z.array(z.string()).optional(),
  scope: z.enum(['latestCompleted', 'latestSubmitted', 'latest', 'any', 'all']).optional(),
  op: z.enum(['eq', 'ne', 'in', 'nin', 'gte', 'gt', 'lte', 'lt', 'isNull', 'notNull', 'hasLabel', 'lacksLabel']).optional(),
  value: z.unknown().optional(),
  statusIn: z.array(z.string()).optional(),
  labelId: z.string().optional(),
  source: z.enum(['dpscd', 'optIn', 'any']).optional(),
  quartersAvailable: z.number().optional(),
  termsEnrolled: z.number().optional(),
  exists: z.boolean().optional()
}).strict()

export { conditionGroupSchema }

export const statusRuleSchema = z.object({
  name: z.string().min(1),
  when: conditionGroupSchema.optional(),
  status: z.string().min(1),
  complete: z.boolean()
}).strict()

export const routingRuleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  when: conditionGroupSchema,
  moveToStageId: z.string().optional(),
  addLabelIds: z.array(z.string()).optional(),
  removeLabelIds: z.array(z.string()).optional(),
  assignUserIds: z.array(z.string()).optional(),
  unassignUserIds: z.array(z.string()).optional(),
  assignSchoolIds: z.array(z.string()).optional(),
  unassignSchoolIds: z.array(z.string()).optional(),
  assignGroups: z.array(z.string()).optional(),
  unassignGroups: z.array(z.string()).optional()
}).strict().superRefine(requireSchoolGroupPairs)

export const actionSchema = z.object({
  when: conditionGroupSchema.optional(),
  addLabelIds: z.array(z.string()).optional(),
  removeLabelIds: z.array(z.string()).optional(),
  assignUserIds: z.array(z.string()).optional(),
  unassignUserIds: z.array(z.string()).optional(),
  assignSchoolIds: z.array(z.string()).optional(),
  unassignSchoolIds: z.array(z.string()).optional(),
  assignGroups: z.array(z.string()).optional(),
  unassignGroups: z.array(z.string()).optional(),
  setFields: z.record(z.unknown()).optional(),
  openForEditing: z.object({
    templateId: z.string().optional(),
    internalNoteTemplate: z.string().optional(),
    subjectTemplate: z.string().optional(),
    messageTemplate: z.string().optional(),
    variables: z.array(z.string()).optional()
  }).optional(),
  closeForEditing: z.object({
    templateId: z.string().optional(),
    internalNoteTemplate: z.string().optional(),
    subjectTemplate: z.string().optional(),
    messageTemplate: z.string().optional()
  }).optional()
}).strict().superRefine(requireSchoolGroupPairs)

/** School and group assignment selectors must be configured together — a school-group assignment targets reps affiliated to a selected school AND in a selected group. */
function requireSchoolGroupPairs(action: { assignSchoolIds?: string[], assignGroups?: string[], unassignSchoolIds?: string[], unassignGroups?: string[] }, ctx: z.RefinementCtx) {
  if (Boolean(action.assignSchoolIds?.length) !== Boolean(action.assignGroups?.length)) {
    ctx.addIssue({ code: 'custom', message: 'School group assignment requires both schools and groups' })
  }
  if (Boolean(action.unassignSchoolIds?.length) !== Boolean(action.unassignGroups?.length)) {
    ctx.addIssue({ code: 'custom', message: 'School group unassignment requires both schools and groups' })
  }
}

export const entryActionSchema = actionSchema
export const exitActionSchema = actionSchema

export const routingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  requiredWhen: conditionGroupSchema.optional(),
  allowedStatuses: z.array(z.string().min(1)).optional(),
  statusRules: z.array(statusRuleSchema).default([]),
  statusLabels: z.record(z.string()).optional(),
  outcomeRules: z.array(routingRuleSchema).default([]),
  entryActions: z.array(entryActionSchema).default([]),
  exitActions: z.array(exitActionSchema).default([])
}).strict()

export type RoutingConfig = z.infer<typeof routingConfigSchema>
export type ConditionGroup = z.infer<typeof conditionGroupSchema>

export const defaultRoutingConfig: RoutingConfig = {
  enabled: false,
  statusRules: [],
  outcomeRules: [],
  entryActions: [],
  exitActions: []
}

export function normalizeRoutingConfig(value: unknown): RoutingConfig {
  return routingConfigSchema.parse(value || defaultRoutingConfig)
}

export function parseRoutingJson(value: string): RoutingConfig {
  return normalizeRoutingConfig(JSON.parse(value))
}

export function collectReferencedStageIds(value: unknown): string[] {
  const ids = new Set<string>()
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    const record = node as Record<string, unknown>
    if (typeof record.stageId === 'string') ids.add(record.stageId)
    if (Array.isArray(record.stageIds)) record.stageIds.filter((id): id is string => typeof id === 'string').forEach(id => ids.add(id))
    Object.values(record).forEach(visit)
  }
  visit(value)
  return [...ids]
}

/**
 * Returns a copy of `value` with every stageId reference rewritten through `remap`
 * (`stageId`, `stageIds[]`, and `moveToStageId`). Unmapped ids are left as-is.
 * Returns the original value when nothing changed.
 */
export function rewriteReferencedStageIds<T>(value: T, remap: ReadonlyMap<string, string>): T {
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(visit)
    const record = node as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(record)) {
      if ((key === 'stageId' || key === 'moveToStageId') && typeof child === 'string') {
        result[key] = remap.get(child) || child
      } else if (key === 'stageIds' && Array.isArray(child)) {
        result[key] = child.map(id => (typeof id === 'string' ? remap.get(id) || id : id))
      } else {
        result[key] = visit(child)
      }
    }
    return result
  }
  const rewritten = visit(value) as T
  return JSON.stringify(rewritten) === JSON.stringify(value) ? value : rewritten
}
