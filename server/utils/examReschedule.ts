import { SubmissionModel } from '../models/Submission'
import type { JobProgress } from '../models/Job'
import { detectRescheduleCandidates, loadExamScheduleContext } from './examSchedulingRun'
import { addSubmissionLabelBulk, removeSubmissionLabel, type SubmittableClientConfig } from './submittable'
import { mapWithConcurrency } from './concurrency'

interface ReschedulePayload {
  sessionLabelId?: string
  sessionName?: string
  nextSessionLabelId?: string
  nextSessionName?: string
}

export async function runExamReschedule(options: {
  cycleId: string
  payload: ReschedulePayload
  setProgress?: (progress: Partial<JobProgress>) => Promise<void>
  submittable?: SubmittableClientConfig
}) {
  const { cycleId, payload, setProgress, submittable } = options
  if (!payload.sessionLabelId) throw new Error('exam_schedule_reschedule payload is missing sessionLabelId')
  if (!payload.nextSessionLabelId) throw new Error('exam_schedule_reschedule payload is missing nextSessionLabelId')

  const context = await loadExamScheduleContext(cycleId)
  if (!context) throw new Error(`Cycle ${cycleId} not found`)
  const { candidates, missing, rescheduleLabelId } = detectRescheduleCandidates(context, payload.sessionLabelId)
  if (missing.length) throw new Error(`Missing Submittable labels: ${missing.join(', ')}`)
  if (!context.labels.some(label => label.externalId === payload.nextSessionLabelId)) {
    throw new Error('Next session label no longer exists in synced metadata')
  }

  const submissionIds = candidates.map(submission => submission.submissionId)
  const sessionName = payload.sessionName || `session ${payload.sessionLabelId}`
  const nextSessionName = payload.nextSessionName || `session ${payload.nextSessionLabelId}`

  // Phase 1: apply the next-session and reschedule labels in Submittable.
  await setProgress?.({ phase: 'labels', message: `Applying ${nextSessionName} and reschedule labels`, processed: 0, total: submissionIds.length * 2, percent: 0 })
  const unapplied: { submissionIds: string[], labelId: string }[] = []
  let labelsProcessed = 0
  for (const labelId of [payload.nextSessionLabelId, rescheduleLabelId!]) {
    const missed = await addSubmissionLabelBulk(submissionIds, labelId, submittable)
    if (missed.length) unapplied.push({ submissionIds: missed, labelId })
    labelsProcessed += submissionIds.length
    await setProgress?.({ phase: 'labels', processed: labelsProcessed, total: submissionIds.length * 2, percent: Math.round((labelsProcessed / Math.max(submissionIds.length * 2, 1)) * 40) })
  }

  // Phase 2: remove the past-session label per submission.
  await setProgress?.({ phase: 'removing', message: `Removing ${sessionName} labels`, processed: 0, total: submissionIds.length, percent: 40 })
  const removeErrors: { submissionId: string, error: string }[] = []
  let removed = 0
  await mapWithConcurrency(submissionIds, 3, async (submissionId) => {
    try {
      await removeSubmissionLabel(submissionId, payload.sessionLabelId!, submittable)
      removed += 1
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // A retried job finds labels already removed by the earlier attempt.
      if (/Submittable API error 404/.test(message)) removed += 1
      else removeErrors.push({ submissionId, error: message })
    }
    await setProgress?.({
      phase: 'removing',
      processed: removed + removeErrors.length,
      total: submissionIds.length,
      percent: 40 + Math.round(((removed + removeErrors.length) / Math.max(submissionIds.length, 1)) * 50),
      message: `Removed ${removed} of ${submissionIds.length} past-session labels`
    })
  })

  // Phase 3: mirror the label changes locally. MongoDB rejects $pull and
  // $addToSet on the same path in one update, so issue them as ordered ops.
  const removedIds = new Set(submissionIds.filter(id => !removeErrors.some(entry => entry.submissionId === id)))
  if (submissionIds.length) {
    await SubmissionModel.bulkWrite([
      ...[...removedIds].map(submissionId => ({
        updateOne: { filter: { submissionId }, update: { $pull: { labelIds: payload.sessionLabelId } } }
      })),
      ...submissionIds.map(submissionId => ({
        updateOne: { filter: { submissionId }, update: { $addToSet: { labelIds: { $each: [payload.nextSessionLabelId!, rescheduleLabelId!] } } } }
      }))
    ], { ordered: true })
  }

  await setProgress?.({ phase: 'completed', processed: submissionIds.length, total: submissionIds.length, percent: 100, message: `Rescheduled ${submissionIds.length} submission(s) to ${nextSessionName}` })
  return {
    rescheduled: submissionIds.length,
    pastSession: { labelId: payload.sessionLabelId, name: sessionName },
    nextSession: { labelId: payload.nextSessionLabelId, name: nextSessionName },
    unappliedLabels: unapplied,
    removeErrors
  }
}
