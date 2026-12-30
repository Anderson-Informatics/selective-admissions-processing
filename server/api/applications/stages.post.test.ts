import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApplicationModel } from '../../models/Application'
import { MetadataModel } from '../../models/Metadata'
import { ReviewStageModel } from '../../models/ReviewStage'
import { recordConfigAudit } from '../../utils/configAudit'
import { defaultRoutingConfig } from '../../utils/routingConfig'

vi.mock('../../models/Application', () => ({ ApplicationModel: { findById: vi.fn() } }))
vi.mock('../../models/Metadata', () => ({ MetadataModel: { findOne: vi.fn() } }))
vi.mock('../../models/ReviewStage', () => ({ ReviewStageModel: { findOne: vi.fn(), create: vi.fn() } }))
vi.mock('../../utils/configAudit', () => ({ recordConfigAudit: vi.fn() }))

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler
let body: Record<string, unknown>

const project = {
  externalId: 'project-1',
  data: {
    reviewStages: [
      { reviewStageId: 'stage-a', stageName: 'Existing', type: 'custom_review', formId: 'form-a', stageOrder: 0 },
      { reviewStageId: 'stage-b', stageName: 'New Stage', type: 'custom_review', formId: 'form-b', stageOrder: 1 }
    ]
  }
}

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (value: Handler) => value)
  handler = (await import('./[id]/stages/index.post')).default as Handler
})

beforeEach(() => {
  vi.clearAllMocks()
  body = { stageId: 'stage-b' }
  vi.stubGlobal('connectDb', vi.fn())
  vi.stubGlobal('requireAuth', vi.fn(async () => ({ email: 'admin@example.test' })))
  vi.stubGlobal('getRouterParam', vi.fn((_event: unknown, name: string) => name === 'id' ? 'app-1' : undefined))
  vi.stubGlobal('readBody', vi.fn(async () => body))
  vi.stubGlobal('createError', (input: object) => Object.assign(new Error('request failed'), input))
  vi.mocked(ApplicationModel.findById).mockReturnValue({
    lean: async () => ({ _id: 'app-1', cycleId: 'cycle-1', projectId: 'project-1' })
  } as never)
  vi.mocked(MetadataModel.findOne).mockReturnValue({ lean: async () => project } as never)
  vi.mocked(ReviewStageModel.findOne).mockReturnValue({ lean: async () => null } as never)
  vi.mocked(ReviewStageModel.create).mockImplementation(async doc => ({ ...doc, toObject: () => doc }) as never)
})

describe('add remote stage to application', () => {
  it('creates a stage doc from the remote stage with a default disabled routing draft', async () => {
    const created = await handler({})
    expect(ReviewStageModel.create).toHaveBeenCalledWith(expect.objectContaining({
      cycleId: 'cycle-1',
      applicationId: 'app-1',
      projectId: 'project-1',
      stageId: 'stage-b',
      name: 'New Stage',
      type: 'custom_review',
      formId: 'form-b',
      order: 1,
      role: 'work',
      routing: defaultRoutingConfig,
      routingDraft: defaultRoutingConfig,
      routingDraftVersion: 1
    }))
    expect(created).toMatchObject({ stageId: 'stage-b', routing: defaultRoutingConfig })
    expect(recordConfigAudit).toHaveBeenCalledWith(expect.objectContaining({ actor: 'admin@example.test', cycleId: 'cycle-1', applicationId: 'app-1' }))
  })

  it('honors an explicit role', async () => {
    body.role = 'hold'
    await handler({})
    expect(ReviewStageModel.create).toHaveBeenCalledWith(expect.objectContaining({ role: 'hold' }))
  })

  it('rejects an invalid role', async () => {
    body.role = 'bogus'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(ReviewStageModel.create).not.toHaveBeenCalled()
  })

  it('rejects when the stage is not on the remote project', async () => {
    body.stageId = 'missing'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(ReviewStageModel.create).not.toHaveBeenCalled()
  })

  it('rejects when project metadata is absent', async () => {
    vi.mocked(MetadataModel.findOne).mockReturnValue({ lean: async () => null } as never)
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
  })

  it('conflicts when the stage already exists locally', async () => {
    vi.mocked(ReviewStageModel.findOne).mockReturnValue({ lean: async () => ({ stageId: 'stage-b' }) } as never)
    await expect(handler({})).rejects.toMatchObject({ statusCode: 409 })
    expect(ReviewStageModel.create).not.toHaveBeenCalled()
  })

  it('rejects a missing application', async () => {
    vi.mocked(ApplicationModel.findById).mockReturnValue({ lean: async () => null } as never)
    await expect(handler({})).rejects.toMatchObject({ statusCode: 404 })
  })

  it('rejects a missing stageId', async () => {
    body = {}
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
  })
})
