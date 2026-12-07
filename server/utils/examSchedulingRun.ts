import { CycleModel } from '../models/Cycle'
import { MetadataModel } from '../models/Metadata'
import { ReviewModel } from '../models/Review'
import { ReviewStageModel } from '../models/ReviewStage'
import { SubmissionModel } from '../models/Submission'
import {
  assignGroups,
  EXAM_LOCATIONS,
  groupLabelNames,
  HSPT_TAKEN_LABEL_NAME,
  labelIdByName,
  normalizeExamSchedulingConfig,
  RESCHEDULE_LABEL_NAME,
  type ExamAssignmentResult,
  type ExamLocation,
  type ExamReviewInput,
  type ExamSchedulingConfig,
  type LabelInfo,
  type SchedulableSubmission,
  examSeasonYear
} from './examScheduling'
import { isWithdrawnSubmission } from './submissionStatus'

export interface ExamScheduleContext {
  cycle: { _id: unknown, year?: string, examScheduling?: Record<string, unknown> }
  config: ExamSchedulingConfig
  labels: LabelInfo[]
  submissions: SchedulableSubmission[]
  seasonYear?: number
}

export async function loadExamScheduleContext(cycleId: string): Promise<ExamScheduleContext | null> {
  const cycle = await CycleModel.findById(cycleId).select('examScheduling year').lean()
  if (!cycle) return null
  const config = normalizeExamSchedulingConfig(cycle.examScheduling as Record<string, unknown> | undefined)
  const [submissions, labels] = await Promise.all([
    SubmissionModel.find({ cycleId }).select('submissionId applicationId submissionIdInt mappedFields.FullName mappedFields.FirstName mappedFields.LastName status labelIds reviewCompletion').lean(),
    MetadataModel.find({ type: 'label' }).select('externalId name').lean()
  ])
  return { cycle, config, labels, submissions: submissions as SchedulableSubmission[], seasonYear: examSeasonYear((cycle as { year?: string }).year) }
}

export async function computeSessionAssignment(
  context: ExamScheduleContext,
  sessionLabelId: string,
  additionalMemberIds: string[] = [],
  location: ExamLocation = 'king'
): Promise<ExamAssignmentResult> {
  const included = new Set(additionalMemberIds)
  const submissions = context.submissions.map(submission => included.has(submission.submissionId)
    ? { ...submission, labelIds: [...new Set([...(submission.labelIds || []), sessionLabelId])] }
    : submission)
  const memberIds = submissions
    .filter(submission => (submission.labelIds || []).includes(sessionLabelId))
    .map(submission => submission.submissionId)
  const cycleId = String(context.cycle._id)
  const [reviews, stages] = await Promise.all([
    ReviewModel.find({ cycleId, submissionId: { $in: memberIds } })
      .select('submissionId applicationId stageId stageName status completedAt createdAt mappedData')
      .lean(),
    ReviewStageModel.find({ cycleId }).select('applicationId stageId name').lean()
  ])
  const reviewsBySubmission = new Map<string, ExamReviewInput[]>()
  for (const review of reviews) {
    const list = reviewsBySubmission.get(review.submissionId) || []
    list.push(review as ExamReviewInput)
    reviewsBySubmission.set(review.submissionId, list)
  }
  return assignGroups({
    submissions,
    stages,
    labels: context.labels,
    reviewsBySubmission,
    sessionLabelId,
    config: context.config,
    location
  })
}

export interface RescheduleDetection {
  /** Non-withdrawn members of the past session lacking the "HSPT Taken" label. */
  candidates: SchedulableSubmission[]
  /** Non-withdrawn members of the past session that already have "HSPT Taken". */
  takenCount: number
  takenLabelId?: string
  rescheduleLabelId?: string
  /** Required label names not present in synced metadata. */
  missing: string[]
}

/** Finds past-session members who did not sit the exam (no "HSPT Taken" label) and need rescheduling. */
export function detectRescheduleCandidates(
  context: ExamScheduleContext,
  pastSessionLabelId: string
): RescheduleDetection {
  const takenLabelId = labelIdByName(context.labels, HSPT_TAKEN_LABEL_NAME)
  const rescheduleLabelId = labelIdByName(context.labels, RESCHEDULE_LABEL_NAME)
  const missing = [
    ...(!takenLabelId ? [HSPT_TAKEN_LABEL_NAME] : []),
    ...(!rescheduleLabelId ? [RESCHEDULE_LABEL_NAME] : [])
  ]
  const candidates: SchedulableSubmission[] = []
  let takenCount = 0
  for (const submission of context.submissions) {
    if (isWithdrawnSubmission(submission)) continue
    const ids = submission.labelIds || []
    if (!ids.includes(pastSessionLabelId)) continue
    if (takenLabelId && ids.includes(takenLabelId)) takenCount += 1
    else candidates.push(submission)
  }
  return {
    candidates,
    takenCount,
    ...(takenLabelId ? { takenLabelId } : {}),
    ...(rescheduleLabelId ? { rescheduleLabelId } : {}),
    missing
  }
}

/** Resolves group label names → Submittable labelIds; returns per-group ids plus any missing names. Only used groups are required. */
export function resolveGroupLabelIds(
  context: ExamScheduleContext,
  usedGroupKeys?: Iterable<string>,
  location: ExamLocation = 'king'
): { labelIdsByGroup: Record<string, string[]>, missing: string[] } {
  const required = usedGroupKeys ? new Set(usedGroupKeys) : undefined
  const idByName = new Map(context.labels.map(label => [label.name.trim().toLowerCase(), label.externalId]))
  const labelIdsByGroup: Record<string, string[]> = {}
  const missing: string[] = []
  for (const def of EXAM_LOCATIONS[location].groupDefs) {
    if (required && !required.has(def.key)) continue
    const ids: string[] = []
    for (const name of groupLabelNames(def, context.config)) {
      const id = idByName.get(name.trim().toLowerCase())
      if (id) ids.push(id)
      else missing.push(name)
    }
    labelIdsByGroup[def.key] = ids
  }
  return { labelIdsByGroup, missing: [...new Set(missing)] }
}
