import { SubmissionModel } from '../models/Submission'
import type { JobProgress } from '../models/Job'
import { addSubmissionLabelBulk, type SubmittableClientConfig } from './submittable'

export interface BulkLabelApplyResult {
  labelId: string
  requested: number
  applied: number
  unapplied: string[]
}

export async function runBulkLabelApply(options: {
  submissionIds: string[]
  labelIds: string[]
  setProgress?: (progress: Partial<JobProgress>) => Promise<void>
  submittable?: SubmittableClientConfig
}): Promise<{ results: BulkLabelApplyResult[] }> {
  const { setProgress, submittable } = options
  const submissionIds = [...new Set(options.submissionIds)]
  const labelIds = [...new Set(options.labelIds)]
  if (!submissionIds.length) throw new Error('bulk_label_apply payload has no submissionIds')
  if (!labelIds.length) throw new Error('bulk_label_apply payload has no labelIds')

  const results: BulkLabelApplyResult[] = []
  const unappliedBySubmission = new Map<string, Set<string>>()
  for (let index = 0; index < labelIds.length; index += 1) {
    const labelId = labelIds[index]!
    await setProgress?.({
      phase: 'labels',
      total: labelIds.length,
      processed: index,
      percent: Math.round((index / labelIds.length) * 90),
      message: `Applying label ${index + 1} of ${labelIds.length} to ${submissionIds.length} submissions`
    })
    const missed = await addSubmissionLabelBulk(submissionIds, labelId, submittable) || []
    results.push({ labelId, requested: submissionIds.length, applied: submissionIds.length - missed.length, unapplied: missed })
    for (const submissionId of missed) {
      const set = unappliedBySubmission.get(submissionId) || new Set<string>()
      set.add(labelId)
      unappliedBySubmission.set(submissionId, set)
    }
  }

  const mirrorOps = submissionIds.map((submissionId) => {
    const applied = labelIds.filter(labelId => !unappliedBySubmission.get(submissionId)?.has(labelId))
    return applied.length
      ? { updateOne: { filter: { submissionId }, update: { $addToSet: { labelIds: { $each: applied } } } } }
      : null
  }).filter((op): op is NonNullable<typeof op> => Boolean(op))
  if (mirrorOps.length) await SubmissionModel.bulkWrite(mirrorOps)

  await setProgress?.({
    phase: 'completed',
    total: labelIds.length,
    processed: labelIds.length,
    percent: 100,
    message: 'Bulk label apply complete'
  })
  return { results }
}
