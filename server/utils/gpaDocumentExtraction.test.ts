import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { providerFromRuntimeConfig } from './gpaDocumentExtraction'
import type { StagedFile } from './gpaDocumentFiles'

const file = {
  entryId: 'entry-1',
  fileId: 'file-1',
  formFieldId: 'field-1',
  fileName: 'transcript.pdf',
  bytes: Buffer.from('%PDF-test'),
  contentType: 'application/pdf',
  mediaKind: 'pdf',
  sha256: 'sha'
} satisfies StagedFile

const openAiResponse = {
  ok: true,
  json: async () => ({ output_text: JSON.stringify({ studentName: null, schoolName: null, legible: true, schoolYears: [], notes: null }) })
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>) {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit
  return JSON.parse(String(init.body)) as { model?: string }
}

describe('providerFromRuntimeConfig', () => {
  const env = { ...process.env }

  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(openAiResponse))
    delete process.env.NUXT_OPENAI_API_KEY
    delete process.env.NUXT_OPENAI_BASE_URL
    delete process.env.NUXT_OPENAI_MODEL
  })

  afterEach(() => {
    process.env = { ...env }
    vi.unstubAllGlobals()
  })

  it('falls back to process.env inside Netlify background functions', async () => {
    process.env.NUXT_OPENAI_API_KEY = 'env-key'
    process.env.NUXT_OPENAI_BASE_URL = 'https://openai.test/v1'
    process.env.NUXT_OPENAI_MODEL = 'env-model'

    const provider = providerFromRuntimeConfig()
    await provider.extract(file, { expectedSchoolYears: ['2025-26'] })

    const fetchMock = vi.mocked(fetch)
    expect(fetchMock).toHaveBeenCalledWith('https://openai.test/v1/responses', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer env-key' })
    }))
    expect(requestBody(fetchMock as never).model).toBe('env-model')
  })

  it('prefers Nitro runtime config when available', async () => {
    process.env.NUXT_OPENAI_API_KEY = 'env-key'
    vi.stubGlobal('useRuntimeConfig', () => ({
      openaiApiKey: 'runtime-key',
      openaiBaseUrl: 'https://runtime.test/v1',
      openaiModel: 'runtime-model'
    }))

    const provider = providerFromRuntimeConfig()
    await provider.extract(file, { expectedSchoolYears: ['2025-26'] })

    const fetchMock = vi.mocked(fetch)
    expect(fetchMock).toHaveBeenCalledWith('https://runtime.test/v1/responses', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer runtime-key' })
    }))
    expect(requestBody(fetchMock as never).model).toBe('runtime-model')
  })
})
