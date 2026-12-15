import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findRuns: vi.fn(), count: vi.fn(), aggregate: vi.fn(), comparisons: vi.fn(), applications: vi.fn(), submissions: vi.fn(), files: vi.fn(), labels: vi.fn() }))
vi.mock('~~/server/models/GpaDocumentRun', () => ({ GpaDocumentRunModel: { find: mocks.findRuns, countDocuments: mocks.count, aggregate: mocks.aggregate } }))
vi.mock('~~/server/utils/gpaDocumentComparison', () => ({ loadDocumentComparisons: mocks.comparisons }))
vi.mock('~~/server/models/Application', () => ({ ApplicationModel: { find: mocks.applications } }))
vi.mock('~~/server/models/Submission', () => ({ SubmissionModel: { find: mocks.submissions } }))
vi.mock('~~/server/models/FormEntry', () => ({ FormEntryModel: { aggregate: mocks.files } }))
vi.mock('~~/server/utils/gpaDocumentPolicy', async () => import('../../../utils/gpaDocumentPolicy'))
vi.mock('~~/server/utils/gpaDocumentRun', () => ({ resolveGpaDocumentLabelIds: mocks.labels }))
vi.mock('~~/server/utils/submissionStatus', async () => import('../../../utils/submissionStatus'))
let queue: (event: unknown) => Promise<{ records: Record<string, unknown>[] }>
let candidates: typeof queue
let query: Record<string, string>
const chain = (value: unknown) => ({ select: () => ({ lean: async () => value }) })

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (fn: typeof queue) => fn)
  queue = (await import('./index.get')).default as unknown as typeof queue
  candidates = (await import('./candidates.get')).default as unknown as typeof candidates
})
beforeEach(() => {
  vi.clearAllMocks()
  query = { cycleId: 'c' }
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn())
  vi.stubGlobal('getQuery', () => query)
  vi.stubGlobal('createError', (value: unknown) => value)
  mocks.count.mockResolvedValue(1)
  mocks.aggregate.mockResolvedValue([])
  mocks.comparisons.mockResolvedValue(new Map())
  mocks.labels.mockResolvedValue({ includeLabelId: 'ood' })
})

describe('advisory document reads', () => {
  it('filters advisory findings separately from official GPA state and batches comparisons after pagination', async () => {
    query = { ...query, assessment: 'likely_incomplete', page: '2', limit: '10' }
    const run = { submissionId: 's', assessment: { outcome: 'likely_incomplete' } }
    const skip = vi.fn().mockReturnValue({ limit: () => ({ lean: async () => [run] }) })
    mocks.findRuns.mockReturnValue({ select: () => ({ sort: () => ({ skip }) }) })
    mocks.comparisons.mockResolvedValue(new Map([[run, { humanGpa: 3, machineGpa: 2 }]]))
    const result = await queue({})
    expect(mocks.findRuns).toHaveBeenCalledWith({ 'cycleId': 'c', 'state': { $ne: 'stale' }, 'assessment.outcome': 'likely_incomplete' })
    expect(skip).toHaveBeenCalledWith(10)
    expect(mocks.comparisons).toHaveBeenCalledExactlyOnceWith('c', [run])
    expect(result.records[0]).toMatchObject({ comparison: { humanGpa: 3 } })
  })

  it('counts only configured upload fields for each application and excludes withdrawn candidates', async () => {
    mocks.applications.mockReturnValue(chain([
      { _id: 'a', name: 'App A', scoring: { gpaDocuments: { enabled: true, uploadFieldIds: ['field-a'] } } },
      { _id: 'b', name: 'App B', scoring: { gpaDocuments: { enabled: true, uploadFieldIds: ['field-b'] } } }
    ]))
    mocks.submissions.mockReturnValue(chain([{ submissionId: 's', applicationId: 'a', mappedFields: {}, labelIds: ['ood'] }, { submissionId: 'withdrawn', applicationId: 'a', status: 'Withdrawn' }]))
    mocks.files.mockResolvedValue([{ _id: { submissionId: 's', fieldId: 'field-b' }, count: 2 }])
    const result = await candidates({})
    expect(result.records).toHaveLength(1)
    expect(result.records[0]).toMatchObject({ fileCount: 0, eligible: false, reasons: ['no files'] })
    expect(result.records[0]).not.toHaveProperty('resolvedSource')
  })

  it('requires a cycle and authentication before reading', async () => {
    query = {}
    await expect(queue({})).rejects.toMatchObject({ statusCode: 400 })
    vi.mocked(requireAuth).mockRejectedValueOnce(new Error('Unauthorized'))
    await expect(candidates({})).rejects.toThrow('Unauthorized')
    expect(mocks.applications).not.toHaveBeenCalled()
  })
})
