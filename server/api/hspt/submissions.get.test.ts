import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  applicationFind: vi.fn(),
  submissionFind: vi.fn(), select: vi.fn(), sort: vi.fn(),
  countDocuments: vi.fn(),
  hsptFind: vi.fn()
}))
vi.mock('~~/server/models/Application', () => ({ ApplicationModel: { find: mocks.applicationFind } }))
vi.mock('~~/server/models/Submission', () => ({ SubmissionModel: {
  find: mocks.submissionFind,
  countDocuments: mocks.countDocuments
} }))
vi.mock('~~/server/models/HSPTResult', () => ({ HSPTResultModel: { find: mocks.hsptFind } }))
vi.mock('~~/server/utils/examApplications', () => ({ isExamHsApplicationName: () => true }))
vi.mock('~~/server/utils/hspt', () => ({
  parseDate: () => ({ key: '' }),
  scoreResultAgainstCandidate: () => null
}))
vi.mock('~~/server/utils/submissionStatus', () => ({ activeSubmissionFilter: () => ({}) }))

let handler: (event: unknown) => Promise<unknown>
let query: Record<string, string>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof handler) => fn)
  handler = (await import('./submissions.get')).default as typeof handler
})

beforeEach(() => {
  vi.clearAllMocks()
  query = { cycleId: 'cycle-1' }
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn())
  vi.stubGlobal('getQuery', () => query)
  vi.stubGlobal('createError', (error: unknown) => error)
  mocks.applicationFind.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'app-1', name: '9th Grade' }] }) })
  mocks.sort.mockReturnValue({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) })
  mocks.select.mockReturnValue({ sort: mocks.sort })
  mocks.submissionFind.mockReturnValue({ select: mocks.select })
  mocks.countDocuments.mockResolvedValue(3)
})

describe('GET /api/hspt/submissions', () => {
  it('defaults to name sort', async () => {
    await handler({})
    expect(mocks.sort).toHaveBeenCalledWith({ 'mappedFields.FullName': 1, '_id': 1 })
  })

  it.each([
    ['submissionIdInt', 'desc', { 'submissionIdInt': -1, 'mappedFields.FullName': 1, '_id': 1 }],
    ['dob', 'asc', { 'mappedFields.DOB': 1, 'mappedFields.FullName': 1, '_id': 1 }],
    ['studentNumber', 'desc', { 'mappedFields.StudentNumber': -1, 'mappedFields.FullName': 1, '_id': 1 }],
    ['dpscd', 'asc', { 'mappedFields.DPSCD': 1, 'mappedFields.FullName': 1, '_id': 1 }],
    ['fullName', 'desc', { 'mappedFields.FullName': -1, '_id': 1 }]
  ])('sorts by %s %s', async (sort, order, expected) => {
    query = { ...query, sort, order }
    await handler({})
    expect(mocks.sort).toHaveBeenCalledWith(expected)
  })

  it.each(['$untrusted', 'toString', 'applicationName', 'exam'])(
    'rejects non-whitelisted sort field %s', async (sort) => {
      query = { ...query, sort, order: 'desc' }
      await handler({})
      expect(mocks.sort).toHaveBeenCalledWith({ 'mappedFields.FullName': -1, '_id': 1 })
    }
  )
})
