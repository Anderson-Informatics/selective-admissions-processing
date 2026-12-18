import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runEssayFinishScoring, runEssayUnassignReviewers } from './essayScoring'
import { runRoutingBatches } from './routingBatches'
import { extractFormSubmissions } from './extraction'
import { mapFormResponsesForCycle } from './responseMapping'
import { refreshReviewCompletion } from './reviewCompletionRefresh'
import { evaluateCycleSubmissions } from './routingRun'
import { buildEssayExport } from './essayExport'
import { ApplicationModel } from '../models/Application'
import { ReviewStageModel } from '../models/ReviewStage'
import { SubmissionModel } from '../models/Submission'
import { ReviewModel } from '../models/Review'
import { RoutingBatchModel } from '../models/RoutingBatch'
import { JobModel } from '../models/Job'
import { MetadataModel } from '../models/Metadata'
import { assignSubmissionReviewers, fetchTeam } from './submittable'

vi.mock('./routingBatches', () => ({ runRoutingBatches: vi.fn() }))
vi.mock('./extraction', () => ({ extractFormSubmissions: vi.fn() }))
vi.mock('./responseMapping', () => ({ mapFormResponsesForCycle: vi.fn() }))
vi.mock('./reviewCompletionRefresh', () => ({ refreshReviewCompletion: vi.fn() }))
vi.mock('./routingRun', () => ({ evaluateCycleSubmissions: vi.fn() }))
vi.mock('./essayExport', () => ({ buildEssayExport: vi.fn() }))
vi.mock('./exportFiles', () => ({ persistJobExport: vi.fn(async (_jobId: string, file: { name?: string } | undefined) => ({ name: file?.name, exportFileId: 'ef-1' })) }))
vi.mock('./submittable', () => ({ addSubmissionLabelBulk: vi.fn(), removeSubmissionLabel: vi.fn(), assignSubmissionReviewers: vi.fn(), fetchTeam: vi.fn() }))
vi.mock('../models/Application', () => ({ ApplicationModel: { find: vi.fn() } }))
vi.mock('../models/ReviewStage', () => ({ ReviewStageModel: { find: vi.fn() } }))
vi.mock('../models/Submission', () => ({ SubmissionModel: { find: vi.fn() } }))
vi.mock('../models/Review', () => ({ ReviewModel: { find: vi.fn() } }))
vi.mock('../models/Metadata', () => ({ MetadataModel: { find: vi.fn() } }))
vi.mock('../models/Job', () => ({ JobModel: { updateOne: vi.fn() } }))
vi.mock('../models/RoutingBatch', () => ({ RoutingBatchModel: { find: vi.fn() } }))

async function* iterate<T>(items: T[]) {
  yield* items
}

const options = { cycleId: 'cycle', actor: 'actor', jobId: 'job' }
const ctx = { applicationId: 'app', applicationName: '9th Grade', essayStageId: 'essay', essayStageName: 'Essay Scoring', statusLabels: {} }
const preparation = { ctx, evaluated: 501, labelSync: { labelsAdded: 0, labelsRemoved: 0, failures: [] } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runRoutingBatches).mockResolvedValue({ status: 'pending', result: { total: 501, processed: 250 } } as never)
})

describe('Finish Scoring batching', () => {
  it('refreshes once, synchronizes beyond 5000 submissions, and queues all-stage routing', async () => {
    vi.mocked(ReviewStageModel.find).mockReturnValue({ lean: async () => [{ applicationId: 'app', stageId: 'essay', name: 'Essay Scoring', formId: 'review' }] } as never)
    vi.mocked(ApplicationModel.find).mockReturnValue({ lean: async () => [{ _id: 'app', name: '9th Grade', initialFormId: 'initial' }] } as never)
    const submissions = Array.from({ length: 5001 }, (_, index) => ({ submissionId: String(index) }))
    vi.mocked(SubmissionModel.find).mockReturnValue({ sort: () => ({ select: () => ({ lean: () => ({ cursor: () => iterate(submissions) }) }) }) } as never)
    vi.mocked(evaluateCycleSubmissions).mockImplementation(async ({ submissionIds }) => ({ submissions: submissionIds!.map(submissionId => ({ submission: { submissionId } })) }) as never)
    const job = { _id: 'job', payload: {}, result: {} }
    const first = await runEssayFinishScoring(options, job as never)
    expect(first.status).toBe('pending')
    expect(extractFormSubmissions).toHaveBeenCalledTimes(2)
    expect(mapFormResponsesForCycle).toHaveBeenCalledTimes(1)
    expect(refreshReviewCompletion).toHaveBeenCalledTimes(1)
    expect(vi.mocked(evaluateCycleSubmissions).mock.calls.flatMap(([scope]) => scope.submissionIds)).toHaveLength(5001)
    expect(runRoutingBatches).toHaveBeenCalledWith(job, undefined, 'essay')
    expect(job.payload).toEqual({ applicationId: 'app', scope: 'all' })
    expect(JobModel.updateOne).toHaveBeenCalled()
    expect(buildEssayExport).not.toHaveBeenCalled()
    job.result = first.result
    await runEssayFinishScoring(options, job as never)
    expect(extractFormSubmissions).toHaveBeenCalledTimes(2)
    expect(refreshReviewCompletion).toHaveBeenCalledTimes(1)
  })

  it('does not produce final statistics or exports for interrupted batches', async () => {
    vi.mocked(runRoutingBatches).mockResolvedValue({ status: 'failed', result: { requiresReview: true } } as never)
    const result = await runEssayFinishScoring(options, { result: { preparation } } as never)
    expect(result).toMatchObject({ status: 'failed', result: { requiresReview: true, preparation } })
    expect(buildEssayExport).not.toHaveBeenCalled()
    expect(extractFormSubmissions).not.toHaveBeenCalled()
  })

  it('builds the final export from moves in every completed batch', async () => {
    vi.mocked(runRoutingBatches).mockResolvedValue({ status: 'completed', result: { total: 501, processed: 501 } } as never)
    const moves = [{ submissionId: 'first' }, { submissionId: 'last' }]
    const batches = moves.map(move => ({ result: {
      evaluated: 250, moves: 1, noAction: 249, backwardMoves: 0,
      actionsApplied: { labelsAdded: 0, labelsRemoved: 0, assignments: 1, statusLabelsSynced: 0, openedForEditing: 0, closedForEditing: 0 },
      movedSubmissions: [move], failures: []
    } }))
    vi.mocked(RoutingBatchModel.find).mockReturnValue({ sort: () => ({ lean: () => ({ cursor: () => iterate(batches) }) }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
    const result = await runEssayFinishScoring(options, { _id: 'job', result: { preparation } } as never)
    expect(result).toMatchObject({ status: 'completed', result: { inEssayStage: 501, routing: { moves: 2, actionsApplied: { assignments: 2 } } } })
    expect(buildEssayExport).toHaveBeenCalledWith(expect.objectContaining({ movedSubmissions: moves, stats: expect.objectContaining({ overall: expect.any(Object) }) }))
    expect(extractFormSubmissions).not.toHaveBeenCalled()
  })
})

function mockEssayStageContext() {
  vi.mocked(ReviewStageModel.find).mockReturnValue({ lean: async () => [{ applicationId: 'app', stageId: 'essay', name: 'Essay Scoring', formId: 'review' }] } as never)
  vi.mocked(ApplicationModel.find).mockReturnValue({ lean: async () => [{ _id: 'app', name: '9th Grade' }] } as never)
}

describe('Clear completed essay assignments', () => {
  beforeEach(() => {
    vi.mocked(fetchTeam).mockResolvedValue([{ userId: 'u1', email: 'a@x' }, { userId: 'u2', email: 'b@x' }] as never)
  })

  it('unassigns each reviewer only from submissions they completed', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', status: 'active' },
      { submissionId: 's2', status: 'active' },
      { submissionId: 's3', status: 'Withdrawn' }
    ] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', reviewerId: 'u1', status: 'completed', completedAt: new Date() },
      { submissionId: 's2', reviewerId: 'u1', status: 'completed', completedAt: new Date() },
      { submissionId: 's1', reviewerId: 'u2', status: 'completed', completedAt: new Date() },
      { submissionId: 's2', reviewerId: 'u2', status: 'in_progress' }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)

    const result = await runEssayUnassignReviewers(options)
    expect(extractFormSubmissions).toHaveBeenCalledWith('cycle', 'review', expect.any(Function), undefined)
    expect(vi.mocked(assignSubmissionReviewers).mock.calls).toEqual([
      [{ submissionIds: ['s1', 's2'], unAssignTeamMemberUserIds: ['u1'] }, undefined],
      [{ submissionIds: ['s1'], unAssignTeamMemberUserIds: ['u2'] }, undefined]
    ])
    expect(result).toMatchObject({ completedReviews: 3, reviewers: 2, submissions: 2, unassigned: 3, skippedReviewers: 0, failures: [], dryRun: false })
  })

  it('resolves reviewers without reviewerId via team email and skips withdrawn submissions', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', status: 'active' },
      { submissionId: 's3', status: 'Withdrawn' }
    ] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', createdBy: 'rev@example.org', status: 'completed', completedAt: new Date() }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { externalId: 'u1', data: { email: 'rev@example.org' } }
    ] }) } as never)

    const result = await runEssayUnassignReviewers(options)
    expect(ReviewModel.find).toHaveBeenCalledWith(expect.objectContaining({ submissionId: { $in: ['s1'] } }))
    expect(assignSubmissionReviewers).toHaveBeenCalledWith({ submissionIds: ['s1'], unAssignTeamMemberUserIds: ['u1'] }, undefined)
    expect(result).toMatchObject({ reviewers: 1, submissions: 1, unassigned: 1 })
  })

  it('counts unresolvable reviewers as skipped', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [{ submissionId: 's1', status: 'active' }] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', status: 'completed', completedAt: new Date() }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)

    const result = await runEssayUnassignReviewers(options)
    expect(assignSubmissionReviewers).not.toHaveBeenCalled()
    expect(result).toMatchObject({ reviewers: 0, unassigned: 0, skippedReviewers: 1 })
  })

  it('skips reviewers who are no longer team members without calling Submittable', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', status: 'active' },
      { submissionId: 's2', status: 'active' }
    ] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', reviewerId: 'u1', status: 'completed', completedAt: new Date() },
      { submissionId: 's2', reviewerId: 'u9', status: 'completed', completedAt: new Date() }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)

    const result = await runEssayUnassignReviewers(options)
    expect(assignSubmissionReviewers).toHaveBeenCalledTimes(1)
    expect(assignSubmissionReviewers).toHaveBeenCalledWith({ submissionIds: ['s1'], unAssignTeamMemberUserIds: ['u1'] }, undefined)
    expect(result).toMatchObject({ reviewers: 1, unassigned: 1, inactiveReviewers: 1, failures: [] })
  })

  it('makes no Submittable calls on dry run', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [{ submissionId: 's1', status: 'active' }] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', reviewerId: 'u1', status: 'completed', completedAt: new Date() }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)

    const result = await runEssayUnassignReviewers({ ...options, dryRun: true })
    expect(assignSubmissionReviewers).not.toHaveBeenCalled()
    expect(result).toMatchObject({ unassigned: 1, submissions: 1, dryRun: true })
  })

  it('captures per-reviewer failures and continues', async () => {
    mockEssayStageContext()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', status: 'active' },
      { submissionId: 's2', status: 'active' }
    ] }) } as never)
    vi.mocked(ReviewModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 's1', reviewerId: 'u1', status: 'completed', completedAt: new Date() },
      { submissionId: 's2', reviewerId: 'u2', status: 'completed', completedAt: new Date() }
    ] }) } as never)
    vi.mocked(MetadataModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
    vi.mocked(assignSubmissionReviewers)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined as never)

    const result = await runEssayUnassignReviewers(options)
    expect(assignSubmissionReviewers).toHaveBeenCalledTimes(2)
    expect(result.unassigned).toBe(1)
    expect(result.submissions).toBe(1)
    expect(result.failures).toEqual([{ reviewerId: 'u1', error: 'boom' }])
  })
})
