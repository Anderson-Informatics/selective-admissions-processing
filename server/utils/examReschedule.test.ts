import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runExamReschedule } from './examReschedule'

const mocks = vi.hoisted(() => ({ load: vi.fn(), detect: vi.fn(), addBulk: vi.fn(), remove: vi.fn(), bulkWrite: vi.fn() }))
vi.mock('./examSchedulingRun', () => ({ loadExamScheduleContext: mocks.load, detectRescheduleCandidates: mocks.detect }))
vi.mock('./submittable', () => ({ addSubmissionLabelBulk: mocks.addBulk, removeSubmissionLabel: mocks.remove }))
vi.mock('../models/Submission', () => ({ SubmissionModel: { bulkWrite: mocks.bulkWrite } }))

const payload = { sessionLabelId: 'nov21', sessionName: 'HSPT Nov 21', nextSessionLabelId: 'dec5', nextSessionName: 'HSPT Dec 5' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.load.mockResolvedValue({ labels: [{ externalId: 'dec5', name: 'HSPT Dec 5' }] })
  mocks.detect.mockReturnValue({ candidates: [{ submissionId: 's1' }, { submissionId: 's2' }], missing: [], rescheduleLabelId: 'resched' })
  mocks.addBulk.mockResolvedValue([])
  mocks.remove.mockResolvedValue(undefined)
})

describe('runExamReschedule', () => {
  it('never combines $pull and $addToSet on labelIds in a single update', async () => {
    await runExamReschedule({ cycleId: 'cycle', payload })
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { filter: { submissionId: string }, update: Record<string, unknown> } }[]
    for (const op of ops) expect(Object.keys(op.updateOne.update)).toHaveLength(1)
    expect(ops.filter(op => op.updateOne.update.$pull)).toHaveLength(2)
    expect(ops.filter(op => op.updateOne.update.$addToSet)).toHaveLength(2)
    expect(ops.at(-1)!.updateOne.update).toEqual({ $addToSet: { labelIds: { $each: ['dec5', 'resched'] } } })
  })

  it('treats an already-removed past label (404) as removed on retry', async () => {
    mocks.remove.mockRejectedValueOnce(new Error('Submittable API error 404: Not Found '))
    const result = await runExamReschedule({ cycleId: 'cycle', payload })
    expect(result.removeErrors).toEqual([])
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { update: Record<string, unknown> } }[]
    expect(ops.filter(op => op.updateOne.update.$pull)).toHaveLength(2)
  })

  it('keeps the past label locally when Submittable removal genuinely fails', async () => {
    mocks.remove.mockImplementation(async (id: string) => {
      if (id === 's2') throw new Error('Submittable API error 500: Server Error ')
    })
    const result = await runExamReschedule({ cycleId: 'cycle', payload })
    expect(result.removeErrors).toEqual([{ submissionId: 's2', error: expect.stringContaining('500') }])
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { filter: { submissionId: string }, update: Record<string, unknown> } }[]
    expect(ops.filter(op => op.updateOne.update.$pull).map(op => op.updateOne.filter.submissionId)).toEqual(['s1'])
  })
})
