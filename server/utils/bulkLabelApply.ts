import { SubmissionModel } from '../models/Submission'
import type { JobProgress } from '../models/Job'
import { addSubmissionLabelBulk, removeSubmissionLabel, type SubmittableClientConfig } from './submittable'
import { mapWithConcurrency } from './concurrency'

export type BulkLabelAction = 'add' | 'remove'

export interface BulkLabelApplyResult {
  labelId: string
  requested: number
  applied: number
  unapplied: string[]
}

export async function runBulkLabelApply(options: {
  action?: BulkLabelAction
  submissionIds: string[]
  labelIds: string[]
  setProgress?: (progress: Partial<JobProgress>) => Promise<void>
  submittable?: SubmittableClientConfig
}): Promise<{ results: BulkLabelApplyResult[] }> {
  const { setProgress, submittable } = options
  const action = options.action || 'add'
  const submissionIds = [...new Set(options.submissionIds)]
  const labelIds = [...new Set(options.labelIds)]
  if (!submissionIds.length) throw new Error('bulk_label_apply payload has no submissionIds')
  if (!labelIds.length) throw new Error('bulk_label_apply payload has no labelIds')

  const results: BulkLabelApplyResult[] = []
  const unappliedBySubmission = new Map<string, Set<string>>()
  const total = labelIds.length * submissionIds.length
  let processed = 0

  for (const labelId of labelIds) {
    await setProgress?.({
      phase: 'labels',
      total,
      processed,
      message: `${action === 'add' ? 'Applying' : 'Removing'} label ${labelId} ${action === 'add' ? 'to' : 'from'} ${submissionIds.length} submissions`
    })
    const missed: string[] = []
    if (action === 'add') {
      missed.push(...(await addSubmissionLabelBulk(submissionIds, labelId, submittable) || []))
      processed += submissionIds.length
    } else {
      await mapWithConcurrency(submissionIds, 3, async (submissionId) => {
        try {
          await removeSubmissionLabel(submissionId, labelId, submittable)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          // A retried job finds labels already removed by the earlier attempt.
          if (!/Submittable API error 404/.test(message)) missed.push(submissionId)
        }
        processed += 1
        await setProgress?.({
          phase: 'labels',
          total,
          processed,
          percent: Math.round((processed / total) * 90),
          message: `Removed label for ${processed - missed.length} of ${submissionIds.length} submissions`
        })
      })
    }
    results.push({ labelId, requested: submissionIds.length, applied: submissionIds.length - missed.length, unapplied: missed })
    for (const submissionId of missed) {
      const set = unappliedBySubmission.get(submissionId) || new Set<string>()
      set.add(labelId)
      unappliedBySubmission.set(submissionId, set)
    }
  }

  const mirrorOps = submissionIds.map((submissionId) => {
    const succeeded = labelIds.filter(labelId => !unappliedBySubmission.get(submissionId)?.has(labelId))
    if (!succeeded.length) return null
    return action === 'add'
      ? { updateOne: { filter: { submissionId }, update: { $addToSet: { labelIds: { $each: succeeded } } } } }
      : { updateOne: { filter: { submissionId }, update: { $pull: { labelIds: { $in: succeeded } } } } }
  }).filter((op): op is NonNullable<typeof op> => Boolean(op))
  if (mirrorOps.length) await SubmissionModel.bulkWrite(mirrorOps)

  await setProgress?.({
    phase: 'completed',
    total,
    processed: total,
    percent: 100,
    message: `Bulk label ${action === 'add' ? 'apply' : 'remove'} complete`
  })
  return { results }
}
