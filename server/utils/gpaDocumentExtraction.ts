import { z } from 'zod'
import type { StagedFile } from './gpaDocumentFiles'

// ---------------------------------------------------------------------------
// GPA document extraction provider boundary.
//
// The provider returns only document-level observations needed to estimate
// readiness for a later GPA calculation. It does not transcribe course rows,
// convert grades, calculate GPA, or make acceptance decisions. The model has
// no tools, no browsing, and no execution.
// ---------------------------------------------------------------------------

const undef = <T>(v: T | null | undefined) => v ?? undefined
const nullishArray = <T extends z.ZodTypeAny>(schema: T) => z.array(schema).nullish().transform(v => v ?? [])

export const extractedPeriodSchema = z.object({
  label: z.string().min(1),
  start: z.number().min(0).max(1),
  end: z.number().min(0).max(1)
})

export const extractedSchoolYearSchema = z.object({
  schoolYear: z.string().min(1),
  coverage: z.number().min(0).max(1),
  periods: nullishArray(extractedPeriodSchema),
  gradesPresent: z.boolean().nullish().transform(undef)
})

export const documentExtractionSchema = z.object({
  studentName: z.string().nullish().transform(undef),
  schoolName: z.string().nullish().transform(undef),
  legible: z.boolean(),
  schoolYears: nullishArray(extractedSchoolYearSchema),
  notes: z.string().nullish().transform(undef)
})

export type DocumentExtraction = z.infer<typeof documentExtractionSchema>

export interface GpaExtractionContext {
  expectedSchoolYears: string[]
}

const JSON_SCHEMA = {
  name: 'gpa_document_completeness',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['studentName', 'schoolName', 'legible', 'schoolYears', 'notes'],
    properties: {
      studentName: { type: ['string', 'null'] },
      schoolName: { type: ['string', 'null'] },
      legible: { type: 'boolean' },
      schoolYears: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['schoolYear', 'coverage', 'periods', 'gradesPresent'],
          properties: {
            schoolYear: { type: 'string' },
            coverage: { type: 'number' },
            periods: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['label', 'start', 'end'],
                properties: {
                  label: { type: 'string' },
                  start: { type: 'number' },
                  end: { type: 'number' }
                }
              }
            },
            gradesPresent: { type: ['boolean', 'null'] }
          }
        }
      },
      notes: { type: ['string', 'null'] }
    }
  }
} as const

function buildPrompt(expectedSchoolYears: string[]) {
  return [
    'You are checking whether a student academic document contains grade evidence for required school years.',
    'This is a document-completeness check only. Do not calculate GPA, transcribe course tables, convert grades, or judge quality.',
    `Return exactly one schoolYears entry for each expected year, in this order: ${expectedSchoolYears.join(', ')}.`,
    'For each expected school year:',
    '- coverage is the fraction of that school year with at least one academic grade, from 0 to 1.',
    '- A complete annual/final grade spans 0–1. One semester spans 0–0.5 or 0.5–1, one trimester spans thirds, and one quarter/marking period spans fourths.',
    '- periods must list each visible grading period with its printed label and normalized start/end fraction, so Q1 is 0–0.25 and Semester 2 is 0.5–1.',
    '- Sum visible grading periods according to the term system used by that school. A file may contain multiple years.',
    '- Use coverage 0 and an empty periods array when the file does not contain any grade evidence for that expected year.',
    '- gradesPresent is true only when coverage is greater than 0.',
    '- schoolYear must exactly match the expected year label supplied above.',
    'Also return:',
    '- studentName: the student name exactly as printed (null if not visible).',
    '- schoolName: the school name exactly as printed (null if not visible).',
    '- legible: false if the document is unreadable, too blurry, cropped, or mostly illegible.',
    '- notes: a brief note only when coverage is ambiguous; otherwise null.',
    'Never invent missing names, schools, years, or grading periods.'
  ].join('\n')
}

export interface GpaExtractionProvider {
  name: string
  extract(file: StagedFile, context: GpaExtractionContext): Promise<{ extraction: DocumentExtraction, model: string }>
}

export interface OpenAIProviderConfig {
  apiKey: string
  baseUrl?: string
  model?: string
  timeoutMs?: number
}

export function createOpenAIProvider(config: OpenAIProviderConfig): GpaExtractionProvider {
  const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
  const model = config.model || 'gpt-6-luna'
  const timeoutMs = config.timeoutMs ?? 120_000
  return {
    name: 'openai',
    async extract(file: StagedFile, context: GpaExtractionContext) {
      const imageMime = /(?:^image\/(jpeg|png)$)/i.test(file.contentType)
        ? file.contentType
        : file.fileName.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
      const contentBlock = file.mediaKind === 'pdf'
        ? { type: 'input_file', filename: file.fileName, file_data: `data:application/pdf;base64,${file.bytes.toString('base64')}` }
        : { type: 'input_image', image_url: `data:${imageMime};base64,${file.bytes.toString('base64')}` }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const isReasoningModel = /^(?:o\d|gpt-[56])/i.test(model)
      try {
        const response = await fetch(`${baseUrl}/responses`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.apiKey}` },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            ...(isReasoningModel ? {} : { temperature: 0 }),
            ...(/^gpt-6/i.test(model) ? { reasoning: { effort: 'none' } } : {}),
            max_output_tokens: 1200,
            store: false, // student PII: do not retain the request or response on OpenAI servers
            input: [{ role: 'user', content: [{ type: 'input_text', text: buildPrompt(context.expectedSchoolYears) }, contentBlock] }],
            text: { format: { type: 'json_schema', name: JSON_SCHEMA.name, strict: true, schema: JSON_SCHEMA.schema } }
          })
        })
        if (!response.ok) {
          const body = await response.text().catch(() => '')
          throw new Error(`OpenAI API error ${response.status}: ${body.slice(0, 300)}`)
        }
        const data = await response.json() as { output?: { type: string, content?: { type: string, text?: string }[] }[], output_text?: string }
        const text = data.output_text
          ?? data.output?.find(o => o.type === 'message')?.content?.find(c => c.type === 'output_text')?.text
        if (!text) throw new Error('OpenAI response contained no output text')
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          throw new Error('OpenAI response was not valid JSON')
        }
        const validated = documentExtractionSchema.safeParse(parsed)
        if (!validated.success) throw new Error(`Extraction failed schema validation: ${validated.error.issues.map(i => i.message).slice(0, 3).join('; ')}`)
        return { extraction: validated.data, model }
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

export function providerFromRuntimeConfig(): GpaExtractionProvider {
  // useRuntimeConfig is a Nitro auto-import and does not exist inside Netlify
  // background functions; fall back to process.env there.
  const config = typeof useRuntimeConfig === 'function'
    ? useRuntimeConfig()
    : {} as Record<string, string | undefined>
  const apiKey = config.openaiApiKey || process.env.NUXT_OPENAI_API_KEY
  if (!apiKey) throw new Error('NUXT_OPENAI_API_KEY is not set')
  return createOpenAIProvider({
    apiKey,
    baseUrl: config.openaiBaseUrl || process.env.NUXT_OPENAI_BASE_URL,
    model: config.openaiModel || process.env.NUXT_OPENAI_MODEL
  })
}
