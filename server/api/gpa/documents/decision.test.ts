import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ find: vi.fn(), createJob: vi.fn(), save: vi.fn() }))
vi.mock('~~/server/models/GpaDocumentRun', () => ({ GpaDocumentRunModel: { findById: mocks.find } }))
vi.mock('~~/server/utils/jobs', () => ({ createJob: mocks.createJob }))
let handler: (event: unknown) => Promise<unknown>
let body: Record<string, unknown>
let run: { state: string, cycleId: string, submissionId: string, decisions: unknown[], save: typeof mocks.save }

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof handler) => fn)
  handler = (await import('./[id]/decision.post')).default as typeof handler
})
beforeEach(() => {
  vi.clearAllMocks()
  body = { action: 'note', rationale: 'Check original document' }
  run = { state: 'analyzed', cycleId: 'c', submissionId: 's', decisions: [], save: mocks.save }
  mocks.find.mockResolvedValue(run)
  mocks.createJob.mockResolvedValue({ _id: 'job' })
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn().mockResolvedValue({ email: 'staff@example.test' }))
  vi.stubGlobal('getRouterParam', () => 'run')
  vi.stubGlobal('readBody', async () => body)
  vi.stubGlobal('createError', (error: unknown) => error)
})

describe('advisory document actions', () => {
  it.each(['accept', 'reject', 'correct'])('rejects the legacy %s mutation', async (action) => {
    body = { action, correctedGpa: 3 }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.createJob).not.toHaveBeenCalled()
  })
  it('records notes only in document history', async () => {
    expect(await handler({})).toMatchObject({ status: 'noted' })
    expect(run.decisions).toEqual([expect.objectContaining({ action: 'note', rationale: body.rationale, actor: 'staff@example.test' })])
    expect(mocks.save).toHaveBeenCalledOnce()
    expect(mocks.createJob).not.toHaveBeenCalled()
  })
  it('retries without making the current assessment stale', async () => {
    body = { action: 'retry' }
    expect(await handler({})).toEqual({ status: 'queued', jobId: 'job' })
    expect(run.state).toBe('analyzed')
    expect(mocks.createJob).toHaveBeenCalledExactlyOnceWith('gpa_documents_process', 'c', 'staff@example.test', { submissionIds: ['s'] })
  })
  it('requires a note and refuses stale changes', async () => {
    body = { action: 'note', rationale: ' ' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    body = { action: 'retry' }
    run.state = 'stale'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.createJob).not.toHaveBeenCalled()
  })
  it('requires authentication', async () => {
    vi.mocked(requireAuth).mockRejectedValueOnce(new Error('Unauthorized'))
    await expect(handler({})).rejects.toThrow('Unauthorized')
    expect(mocks.find).not.toHaveBeenCalled()
  })
})
