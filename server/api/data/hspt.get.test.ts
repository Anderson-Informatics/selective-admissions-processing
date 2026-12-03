import { text } from 'node:stream/consumers'
import type { Readable } from 'node:stream'
import { parse } from 'csv-parse/sync'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HSPTResultModel } from '../../models/HSPTResult'
import { SubmissionModel } from '../../models/Submission'
import { recordDisclosure } from '../../utils/disclosureAudit'

vi.mock('../../models/HSPTResult', () => ({
  HSPTResultModel: {
    find: vi.fn()
  }
}))

vi.mock('../../models/Submission', () => ({
  SubmissionModel: {
    find: vi.fn(),
    countDocuments: vi.fn()
  }
}))

vi.mock('../../utils/disclosureAudit', () => ({
  recordDisclosure: vi.fn(async () => {})
}))

let handler: (event: unknown) => Promise<unknown>
const connectDb = vi.fn(async () => {})

function submissionQuery(submissions: unknown[], count = submissions.length) {
  const query = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(submissions)
  }
  vi.mocked(SubmissionModel.find).mockReturnValue(query as never)
  vi.mocked(SubmissionModel.countDocuments).mockResolvedValue(count)
  return query
}

function hsptQuery(results: unknown[]) {
  const query = {
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(results)
  }
  vi.mocked(HSPTResultModel.find).mockReturnValue(query as never)
  return query
}

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof handler) => fn)
  handler = (await import('./hspt.get')).default as typeof handler
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('useRuntimeConfig', () => ({ dataKey: 'private-key', dataSecret: 'private-secret' }))
  vi.stubGlobal('getHeader', (event: { authorization?: string }) => event.authorization)
  vi.stubGlobal('getQuery', (event: { query?: Record<string, string> }) => event.query || {})
  vi.stubGlobal('createError', ({ statusCode, statusMessage }: { statusCode: number, statusMessage: string }) =>
    Object.assign(new Error(statusMessage), { statusCode }))
  vi.stubGlobal('connectDb', connectDb)
  vi.stubGlobal('setHeader', vi.fn())
  vi.stubGlobal('sendStream', async (_event: unknown, stream: Readable) => text(stream))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GET /api/data/hspt', () => {
  it.each([undefined, 'Bearer wrong-key', 'Basic private-key', 'Bearer private-key extra'])(
    'rejects a missing or invalid authorization header: %s',
    async (authorization) => {
      await expect(handler({ authorization })).rejects.toMatchObject({ statusCode: 401 })
      expect(connectDb).not.toHaveBeenCalled()
      expect(SubmissionModel.find).not.toHaveBeenCalled()
      expect(HSPTResultModel.find).not.toHaveBeenCalled()
    }
  )

  it.each([
    { dataKey: '', dataSecret: 'private-secret' },
    { dataKey: 'private-key', dataSecret: '' }
  ])('fails closed if either credential is unset', async (config) => {
    vi.stubGlobal('useRuntimeConfig', () => config)
    await expect(handler({ authorization: 'Bearer private-key' })).rejects.toMatchObject({ statusCode: 503 })
    expect(connectDb).not.toHaveBeenCalled()
  })

  it('returns hspt_taken for DPSCD=Yes submissions only', async () => {
    const submissions = [
      { submissionId: 's1', submissionIdInt: 42, cycleId: 'cycle-1', mappedFields: { StudentNumber: '00123' } },
      { submissionId: 's2', submissionIdInt: 43, cycleId: 'cycle-1', mappedFields: { StudentNumber: '00456' } },
      { submissionId: 's3', cycleId: 'cycle-1', mappedFields: {} }
    ]
    const query = submissionQuery(submissions, 3)
    const linked = hsptQuery([{ linkedSubmissionId: 's1', cycleId: 'cycle-1' }])

    const result = await handler({ authorization: 'Bearer private-key', query: { format: 'json', page: '2', limit: '3' } })

    expect(connectDb).toHaveBeenCalledOnce()
    expect(SubmissionModel.find).toHaveBeenCalledWith(expect.objectContaining({
      'status': { $not: /^withdrawn$/i },
      'mappedFields.DPSCD': /^yes$/i
    }))
    expect(query.select).toHaveBeenCalledWith(expect.stringContaining('mappedFields.StudentNumber'))
    expect(query.sort).toHaveBeenCalledWith({ _id: 1 })
    expect(query.skip).toHaveBeenCalledWith(3)
    expect(query.limit).toHaveBeenCalledWith(3)
    expect(HSPTResultModel.find).toHaveBeenCalledWith({
      linkedSubmissionId: { $in: ['s1', 's2', 's3'] },
      status: 'linked'
    })
    expect(linked.select).toHaveBeenCalledWith('linkedSubmissionId cycleId')
    expect(result).toEqual({
      hspt: [
        { submissionId: 's1', submissionIdInt: 42, student_number: '00123', hspt_taken: true },
        { submissionId: 's2', submissionIdInt: 43, student_number: '00456', hspt_taken: false },
        { submissionId: 's3', submissionIdInt: null, student_number: null, hspt_taken: false }
      ],
      total: 3,
      page: 2,
      limit: 3
    })
    expect(recordDisclosure).toHaveBeenCalledWith(expect.objectContaining({
      actor: 'data-api',
      action: 'data_api_disclosure',
      entityType: 'hspt',
      entityId: 'all'
    }))
  })

  it('does not count linked results from another cycle', async () => {
    submissionQuery([{ submissionId: 's1', cycleId: 'cycle-1', mappedFields: { StudentNumber: '1' } }])
    hsptQuery([{ linkedSubmissionId: 's1', cycleId: 'cycle-2' }])

    const result = await handler({ authorization: 'Bearer private-key' })

    expect(result).toMatchObject({ hspt: [{ submissionId: 's1', hspt_taken: false }] })
  })

  it('does not count unlinked or rejected results', async () => {
    submissionQuery([{ submissionId: 's1', cycleId: 'cycle-1', mappedFields: {} }])
    hsptQuery([])

    const result = await handler({ authorization: 'Bearer private-key' })

    expect(HSPTResultModel.find).toHaveBeenCalledWith(expect.objectContaining({ status: 'linked' }))
    expect(result).toMatchObject({ hspt: [{ hspt_taken: false }] })
  })

  it('rejects invalid pagination', async () => {
    await expect(handler({ authorization: 'Bearer private-key', query: { limit: '0' } }))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(handler({ authorization: 'Bearer private-key', query: { limit: '101' } }))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(handler({ authorization: 'Bearer private-key', query: { page: 'abc' } }))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects an invalid format', async () => {
    await expect(handler({ authorization: 'Bearer private-key', query: { format: 'xml' } }))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it('streams csv rows for DPSCD=Yes submissions', async () => {
    const submissions = [
      { submissionId: 's1', submissionIdInt: 42, cycleId: 'c1', mappedFields: { StudentNumber: '00123' } },
      { submissionId: 's2', submissionIdInt: 7, cycleId: 'c1', mappedFields: { StudentNumber: '00456' } }
    ]
    async function* cursor() {
      yield* submissions
    }
    const query = {
      select: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      lean: vi.fn().mockReturnThis(),
      cursor: vi.fn().mockImplementation(() => Object.assign(cursor(), { close: vi.fn() }))
    }
    vi.mocked(SubmissionModel.find).mockReturnValue(query as never)
    hsptQuery([{ linkedSubmissionId: 's1', cycleId: 'c1' }])

    const csv = await handler({ authorization: 'Bearer private-key', query: { format: 'csv' } })

    const rows = parse(csv as string, { columns: true }) as Record<string, string>[]
    expect(rows).toEqual([
      { submissionId: 's1', submissionIdInt: '42', student_number: '00123', hspt_taken: 'true' },
      { submissionId: 's2', submissionIdInt: '7', student_number: '00456', hspt_taken: 'false' }
    ])
    expect(SubmissionModel.find).toHaveBeenCalledWith(expect.objectContaining({ 'mappedFields.DPSCD': /^yes$/i }))
    expect(recordDisclosure).toHaveBeenCalledWith(expect.objectContaining({ detail: { format: 'csv' } }))
  })
})
