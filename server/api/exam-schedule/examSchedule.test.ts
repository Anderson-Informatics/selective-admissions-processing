import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ load: vi.fn(), compute: vi.fn(), resolve: vi.fn(), createJob: vi.fn(), detect: vi.fn() }))
vi.mock('~~/server/utils/examSchedulingRun', () => ({ loadExamScheduleContext: mocks.load, computeSessionAssignment: mocks.compute, resolveGroupLabelIds: mocks.resolve, detectRescheduleCandidates: mocks.detect }))
vi.mock('~~/server/utils/jobs', () => ({ createJob: mocks.createJob }))
vi.mock('~~/server/utils/examScheduling', async () => import('../../utils/examScheduling'))

type Handler = (event: unknown) => Promise<unknown>
let finalize: Handler
let preview: Handler
let reschedule: Handler
const member = { submissionId: 'student', fullName: 'Student Name', submissionIdInt: 123, completionBlocked: true, missingRequiredReviews: ['IEP Review'] }

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (handler: Handler) => handler)
  finalize = (await import('./finalize.post')).default as Handler
  preview = (await import('./preview.post')).default as Handler
  reschedule = (await import('./reschedule.post')).default as Handler
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('requireAuth', vi.fn(async () => ({ email: 'admin' })))
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('readBody', vi.fn(async () => ({ cycleId: 'cycle', sessionLabelId: 'session' })))
  vi.stubGlobal('createError', (input: object) => Object.assign(new Error('request failed'), input))
  mocks.load.mockResolvedValue({ config: { messageTemplateId: 'template', examLabelTemplate: 'Exam - {letter}', groups: {}, colorLabels: {} }, labels: [{ externalId: 'session', name: 'HSPT Nov 21' }] })
  mocks.compute.mockResolvedValue({ groups: { RED: [] }, assignments: {}, diagnostics: [], unassignedIds: ['student'], members: { student: member } })
  mocks.resolve.mockReturnValue({ missing: [] })
  mocks.createJob.mockResolvedValue({ _id: 'job' })
})
afterEach(() => vi.unstubAllGlobals())

describe('exam schedule routes', () => {
  it('rejects unassigned blockers before enqueueing', async () => {
    await expect(finalize({})).rejects.toMatchObject({ statusCode: 409, data: { blockers: [member] } })
    expect(mocks.createJob).not.toHaveBeenCalled()
  })

  it('returns unassigned blockers and non-blocking actual-review warnings separately', async () => {
    await expect(preview({})).resolves.toMatchObject({ blockers: [member], reviewWarnings: [member], assignedCount: 0, unassignedCount: 1, members: { student: member } })
  })

  it('enqueues when only actual-review warnings remain', async () => {
    mocks.compute.mockResolvedValue({ groups: { IEP504: ['student'] }, assignments: { student: 'IEP504' }, diagnostics: [], unassignedIds: [], members: { student: { ...member, completionBlocked: false } } })
    await expect(finalize({})).resolves.toEqual({ jobId: 'job', assigned: 1 })
    expect(mocks.createJob).toHaveBeenCalledWith('exam_schedule_finalize', 'cycle', 'admin', expect.objectContaining({ assignments: { student: 'IEP504' } }))
  })
})

describe('reschedule route', () => {
  const rescheduleLabels = [
    { externalId: 'session', name: 'HSPT Nov 7' },
    { externalId: 'next', name: 'HSPT Nov 21' },
    { externalId: 'taken', name: 'HSPT Taken' },
    { externalId: 'resched', name: '00-Reschedule Exam' }
  ]
  const rescheduleContext = {
    config: { sessionLabelPattern: '^HSPT\\s+', groups: {}, colorLabels: {} },
    labels: rescheduleLabels,
    submissions: [
      { submissionId: 'a', status: 'submitted', labelIds: ['session'], mappedFields: { FullName: 'A Student' }, submissionIdInt: 1 },
      { submissionId: 'b', status: 'submitted', labelIds: ['session', 'taken'], submissionIdInt: 2 },
      { submissionId: 'c', status: 'submitted', labelIds: ['next'], submissionIdInt: 3 }
    ]
  }

  beforeEach(() => {
    mocks.load.mockResolvedValue(rescheduleContext)
    mocks.detect.mockReturnValue({
      candidates: [rescheduleContext.submissions[0]],
      takenCount: 1,
      takenLabelId: 'taken',
      rescheduleLabelId: 'resched',
      missing: []
    })
  })

  it('dry-run returns the next session and candidates without enqueueing', async () => {
    vi.stubGlobal('readBody', vi.fn(async () => ({ cycleId: 'cycle', sessionLabelId: 'session', dryRun: true })))
    const result = await reschedule({}) as { nextSession: { name: string }, rescheduling: { submissionId: string }[], alreadyTaken: number }
    expect(result.nextSession.name).toBe('HSPT Nov 21')
    expect(result.rescheduling.map(item => item.submissionId)).toEqual(['a'])
    expect(result.alreadyTaken).toBe(1)
    expect(mocks.createJob).not.toHaveBeenCalled()
  })

  it('commit enqueues the reschedule job', async () => {
    await expect(reschedule({})).resolves.toEqual({ jobId: 'job', rescheduling: 1, nextSession: 'HSPT Nov 21' })
    expect(mocks.createJob).toHaveBeenCalledWith('exam_schedule_reschedule', 'cycle', 'admin', expect.objectContaining({
      sessionLabelId: 'session', nextSessionLabelId: 'next'
    }))
  })

  it('rejects when no later session exists', async () => {
    vi.stubGlobal('readBody', vi.fn(async () => ({ cycleId: 'cycle', sessionLabelId: 'next' })))
    await expect(reschedule({})).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.createJob).not.toHaveBeenCalled()
  })

  it('rejects when required labels are missing from metadata', async () => {
    mocks.detect.mockReturnValue({ candidates: [], takenCount: 0, missing: ['00-Reschedule Exam'] })
    await expect(reschedule({})).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.createJob).not.toHaveBeenCalled()
  })
})
