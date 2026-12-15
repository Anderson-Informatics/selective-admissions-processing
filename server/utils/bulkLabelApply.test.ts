import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runBulkLabelApply } from './bulkLabelApply'

const mocks = vi.hoisted(() => ({ addBulk: vi.fn(), remove: vi.fn(), bulkWrite: vi.fn() }))
vi.mock('./submittable', () => ({ addSubmissionLabelBulk: mocks.addBulk, removeSubmissionLabel: mocks.remove }))
vi.mock('../models/Submission', () => ({ SubmissionModel: { bulkWrite: mocks.bulkWrite } }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.addBulk.mockResolvedValue([])
})

describe('runBulkLabelApply', () => {
  it('applies each label to the deduplicated submission list', async () => {
    await runBulkLabelApply({ submissionIds: ['s1', 's1', 's2'], labelIds: ['l1', 'l2'] })
    expect(mocks.addBulk).toHaveBeenNthCalledWith(1, ['s1', 's2'], 'l1', undefined)
    expect(mocks.addBulk).toHaveBeenNthCalledWith(2, ['s1', 's2'], 'l2', undefined)
  })

  it('reports per-label unapplied ids and mirrors only applied labels locally', async () => {
    mocks.addBulk.mockImplementation(async (ids: string[], labelId: string) => labelId === 'l2' ? ['s2'] : [])
    const result = await runBulkLabelApply({ submissionIds: ['s1', 's2'], labelIds: ['l1', 'l2'] })
    expect(result.results).toEqual([
      { labelId: 'l1', requested: 2, applied: 2, unapplied: [] },
      { labelId: 'l2', requested: 2, applied: 1, unapplied: ['s2'] }
    ])
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { filter: { submissionId: string }, update: Record<string, unknown> } }[]
    expect(ops).toEqual([
      { updateOne: { filter: { submissionId: 's1' }, update: { $addToSet: { labelIds: { $each: ['l1', 'l2'] } } } } },
      { updateOne: { filter: { submissionId: 's2' }, update: { $addToSet: { labelIds: { $each: ['l1'] } } } } }
    ])
  })

  it('skips the local mirror when nothing was applied', async () => {
    mocks.addBulk.mockResolvedValue(['s1'])
    await runBulkLabelApply({ submissionIds: ['s1'], labelIds: ['l1'] })
    expect(mocks.bulkWrite).not.toHaveBeenCalled()
  })

  it('rejects empty input', async () => {
    await expect(runBulkLabelApply({ submissionIds: [], labelIds: ['l1'] })).rejects.toThrow('submissionIds')
    await expect(runBulkLabelApply({ submissionIds: ['s1'], labelIds: [] })).rejects.toThrow('labelIds')
  })

  it('removes labels per submission and mirrors with $pull', async () => {
    const result = await runBulkLabelApply({ action: 'remove', submissionIds: ['s1', 's2'], labelIds: ['l1'] })
    expect(mocks.remove).toHaveBeenCalledTimes(2)
    expect(mocks.remove).toHaveBeenCalledWith('s1', 'l1', undefined)
    expect(result.results).toEqual([{ labelId: 'l1', requested: 2, applied: 2, unapplied: [] }])
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { filter: { submissionId: string }, update: Record<string, unknown> } }[]
    expect(ops).toEqual([
      { updateOne: { filter: { submissionId: 's1' }, update: { $pull: { labelIds: { $in: ['l1'] } } } } },
      { updateOne: { filter: { submissionId: 's2' }, update: { $pull: { labelIds: { $in: ['l1'] } } } } }
    ])
  })

  it('treats 404s during removal as already removed but reports real errors', async () => {
    mocks.remove.mockImplementation(async (id: string) => {
      if (id === 's2') throw new Error('Submittable API error 404: Not Found ')
      if (id === 's3') throw new Error('Submittable API error 500: Server Error ')
    })
    const result = await runBulkLabelApply({ action: 'remove', submissionIds: ['s1', 's2', 's3'], labelIds: ['l1'] })
    expect(result.results[0]).toEqual({ labelId: 'l1', requested: 3, applied: 2, unapplied: ['s3'] })
    const ops = mocks.bulkWrite.mock.calls[0]![0] as { updateOne: { filter: { submissionId: string } } }[]
    expect(ops.map(op => op.updateOne.filter.submissionId)).toEqual(['s1', 's2'])
  })
})
