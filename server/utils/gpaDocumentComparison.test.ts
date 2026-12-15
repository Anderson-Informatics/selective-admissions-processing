import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compareDocumentGpa, loadDocumentComparisons } from './gpaDocumentComparison'

const mocks = vi.hoisted(() => ({ reviews: vi.fn(), stages: vi.fn() }))
vi.mock('../models/Review', () => ({ ReviewModel: { find: mocks.reviews } }))
vi.mock('../models/ReviewStage', () => ({ ReviewStageModel: { find: mocks.stages } }))

const review = (gpa: unknown, overrides = {}) => ({
  entryId: 'human-1', stageId: 'record', stageName: 'GPA Recording', status: 'completed',
  completedAt: new Date('2026-11-01'), mappedData: { AbleToRecord: 'Yes', CumulativeGPA: gpa }, ...overrides
})

beforeEach(() => vi.clearAllMocks())

describe('document GPA comparison', () => {
  it('preserves precision and signed and absolute differences including zero', () => {
    expect(compareDocumentGpa(3.123456, [review(3)])).toMatchObject({ humanGpa: 3, machineGpa: 3.123456, reviewId: 'human-1' })
    expect(compareDocumentGpa(3.123456, [review(3)]).difference).toBeCloseTo(0.123456, 10)
    expect(compareDocumentGpa(0, [review('0')])).toMatchObject({ difference: 0, absoluteDifference: 0 })
    expect(compareDocumentGpa(2, [review(3)])).toMatchObject({ difference: -1, absoluteDifference: 1 })
  })

  it('uses latest completed human recording without falling back to older usable values', () => {
    const old = review(3, { completedAt: new Date('2026-10-01') })
    expect(compareDocumentGpa(3, [old, review(4)]).humanGpa).toBe(4)
    expect(compareDocumentGpa(3, [old, review(4, { mappedData: { AbleToRecord: 'No', CumulativeGPA: 4 } })])).toMatchObject({ humanGpa: null, difference: null })
    expect(compareDocumentGpa(3, [old, review(null)])).toMatchObject({ humanGpa: null, difference: null })
  })

  it('ignores incomplete, COI, partial and external-source reviews', () => {
    const reviews = [review(4, { status: 'in_progress', completedAt: undefined }), review(4, { mappedData: { ConflictOfInterest: 'Yes', AbleToRecord: 'Yes', CumulativeGPA: 4 } }), review(4, { stageName: 'Partial GPA' }), review(4, { stageName: 'External GPA' })]
    expect(compareDocumentGpa(3, reviews)).toMatchObject({ humanGpa: null, difference: null, unavailableReason: 'No completed GPA Recording review' })
  })

  it.each([undefined, null, '', 'bad', -1, 4.4, Infinity, NaN])('rejects invalid human GPA %s', (value) => {
    expect(compareDocumentGpa(3, [review(value)]).humanGpa).toBeNull()
  })

  it('breaks completion-date ties by createdAt and handles missing machine GPA', () => {
    expect(compareDocumentGpa(null, [review(2, { createdAt: new Date('2026-10-01') }), review(3, { createdAt: new Date('2026-10-02') })])).toMatchObject({ humanGpa: 3, difference: null, unavailableReason: 'No usable machine core GPA' })
  })

  it('batches reads and scopes stage identity and reviews to each application', async () => {
    mocks.reviews.mockReturnValue({ select: () => ({ lean: async () => [
      { ...review(3), stageName: 'Old name', submissionId: 's1', applicationId: 'a1' },
      { ...review(4), submissionId: 's1', applicationId: 'a2', completedAt: new Date('2026-12-01') }
    ] }) })
    mocks.stages.mockReturnValue({ select: () => ({ lean: async () => [{ applicationId: 'a1', stageId: 'record', name: 'GPA Recording' }] }) })
    const runs = [{ submissionId: 's1', applicationId: 'a1', results: [{ scope: 'core', value: 3.2 }] }, { submissionId: 's1', applicationId: 'a1', results: [{ scope: 'core', value: 2 }] }]
    const comparisons = await loadDocumentComparisons('cycle', runs)
    expect(comparisons.get(runs[0]!)?.humanGpa).toBe(3)
    expect(comparisons.get(runs[1]!)?.difference).toBe(-1)
    expect(mocks.reviews).toHaveBeenCalledTimes(1)
    expect(mocks.stages).toHaveBeenCalledTimes(1)
  })
})
