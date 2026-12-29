import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  find: vi.fn(), sort: vi.fn(), aggregate: vi.fn(),
  countDocuments: vi.fn(), distinct: vi.fn(), submissionFind: vi.fn()
}))
vi.mock('~~/server/models/HSPTResult', () => ({ HSPTResultModel: {
  find: mocks.find,
  aggregate: mocks.aggregate,
  countDocuments: mocks.countDocuments,
  distinct: mocks.distinct
} }))
vi.mock('~~/server/models/Submission', () => ({ SubmissionModel: { find: mocks.submissionFind } }))

let handler: (event: unknown) => Promise<unknown>
let query: Record<string, string>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof handler) => fn)
  handler = (await import('./index.get')).default as typeof handler
})

beforeEach(() => {
  vi.clearAllMocks()
  query = { cycleId: 'cycle-1' }
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn())
  vi.stubGlobal('getQuery', () => query)
  vi.stubGlobal('createError', (error: unknown) => error)
  mocks.sort.mockReturnValue({ skip: () => ({ limit: () => ({ lean: async () => [{ _id: 'r1' }] }) }) })
  mocks.find.mockReturnValue({ sort: mocks.sort })
  mocks.submissionFind.mockReturnValue({ select: () => ({ lean: async () => [] }) })
  mocks.countDocuments.mockResolvedValue(10)
  mocks.distinct.mockResolvedValue(['name+dob'])
  mocks.aggregate.mockResolvedValue([{ _id: 'r1' }])
})

describe('GET /api/hspt', () => {
  it('defaults to lastName sort', async () => {
    expect(await handler({})).toMatchObject({ total: 10, page: 1 })
    expect(mocks.find).toHaveBeenCalledWith({ cycleId: 'cycle-1' })
    expect(mocks.sort).toHaveBeenCalledWith({ lastName: 1, firstName: 1, _id: 1 })
    expect(mocks.aggregate).not.toHaveBeenCalled()
  })

  it.each([
    ['overall', { overall: -1, lastName: 1, firstName: 1, _id: 1 }],
    ['firstName', { firstName: -1, lastName: 1, _id: 1 }],
    ['status', { status: 1, lastName: 1, firstName: 1, _id: 1 }],
    ['birth', { birth: 1, lastName: 1, firstName: 1, _id: 1 }]
  ])('sorts by whitelisted field %s', async (sort, expected) => {
    query = { ...query, sort, order: sort === 'status' || sort === 'birth' ? 'asc' : 'desc' }
    await handler({})
    expect(mocks.sort).toHaveBeenCalledWith(expected)
  })

  it('uses a nulls-last aggregation for matchScore sorting', async () => {
    query = { ...query, sort: 'matchScore', order: 'desc', page: '2', limit: '25' }
    await handler({})
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.aggregate).toHaveBeenCalledWith([
      { $match: { cycleId: 'cycle-1' } },
      { $set: { _noScore: { $eq: [{ $ifNull: ['$matchScore', null] }, null] } } },
      { $sort: { _noScore: 1, matchScore: -1, lastName: 1, firstName: 1, _id: 1 } },
      { $skip: 25 },
      { $limit: 25 },
      { $unset: '_noScore' }
    ])
  })

  it('filters by batch and returns distinct batches', async () => {
    query = { ...query, batch: 'B2', matchType: 'name+dob' }
    const response = await handler({}) as { batches: string[] }
    expect(mocks.find).toHaveBeenCalledWith({ cycleId: 'cycle-1', batch: 'B2', matchType: 'name+dob' })
    expect(mocks.distinct).toHaveBeenCalledWith('batch', { cycleId: 'cycle-1', batch: { $exists: true, $nin: [null, ''] } })
    expect(response.batches).toEqual(['name+dob'])
  })

  it('rejects arbitrary sort fields', async () => {
    query.sort = '$untrusted'
    await handler({})
    expect(mocks.sort).toHaveBeenCalledWith({ lastName: 1, firstName: 1, _id: 1 })
    expect(mocks.aggregate).not.toHaveBeenCalled()
  })
})
