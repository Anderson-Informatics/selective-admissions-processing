import { ReviewModel } from '../models/Review'
import { ReviewStageModel } from '../models/ReviewStage'
import { isConflictOfInterestReview, type RoutingReview } from './routingEvaluator'

export interface GpaDocumentComparison {
  machineGpa: number | null
  humanGpa: number | null
  difference: number | null
  absoluteDifference: number | null
  reviewId?: string
  completedAt?: Date | string
  unavailableReason?: string
}

function validGpa(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 && n <= 4.3 ? n : null
}

export function compareDocumentGpa(machine: number | null | undefined, reviews: Array<RoutingReview & { entryId?: string }>): GpaDocumentComparison {
  const latest = reviews.filter(r => /^gpa recording$/i.test(r.stageName?.trim() || '') && !isConflictOfInterestReview(r)
    && (r.completedAt || /^(complete|completed)$/i.test(r.status?.trim() || '')))
    .sort((a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime()
      || new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0]
  const able = /^yes$/i.test(String(latest?.mappedData?.AbleToRecord ?? '').trim())
  const humanGpa = able ? validGpa(latest?.mappedData?.CumulativeGPA) : null
  const machineGpa = validGpa(machine)
  const difference = machineGpa != null && humanGpa != null ? machineGpa - humanGpa : null
  return {
    machineGpa, humanGpa, difference, absoluteDifference: difference == null ? null : Math.abs(difference),
    reviewId: latest?.entryId, completedAt: latest?.completedAt,
    unavailableReason: !latest ? 'No completed GPA Recording review' : !able ? 'Latest GPA Recording review cannot record GPA' : humanGpa == null ? 'Human GPA is missing or invalid' : machineGpa == null ? 'No usable machine core GPA' : undefined
  }
}

export async function loadDocumentComparisons(cycleId: string, runs: Array<{ submissionId: string, applicationId?: string, results?: { scope: string, value?: number | null }[] }>) {
  const ids = [...new Set(runs.map(r => r.submissionId))]
  if (!ids.length) return new Map<(typeof runs)[number], GpaDocumentComparison>()
  const [reviews, stages] = await Promise.all([
    ReviewModel.find({ cycleId, submissionId: { $in: ids } }).select('submissionId applicationId stageId stageName status completedAt createdAt entryId mappedData').lean(),
    ReviewStageModel.find({ cycleId }).select('applicationId stageId name').lean()
  ])
  const names = new Map(stages.map(s => [`${s.applicationId}|${s.stageId}`, s.name]))
  const bySubmission = new Map<string, typeof reviews>()
  for (const review of reviews) {
    const group = bySubmission.get(review.submissionId) || []
    group.push({ ...review, stageName: names.get(`${review.applicationId}|${review.stageId}`) || review.stageName })
    bySubmission.set(review.submissionId, group)
  }
  return new Map(runs.map(run => [run, compareDocumentGpa(run.results?.find(r => r.scope === 'core')?.value,
    (bySubmission.get(run.submissionId) || []).filter(r => !run.applicationId || r.applicationId === run.applicationId))]))
}
