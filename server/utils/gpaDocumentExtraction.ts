import { z } from 'zod'
import type { StagedFile } from './gpaDocumentFiles'

// ---------------------------------------------------------------------------
// GPA document extraction provider boundary.
//
// The provider returns raw, uncalculated observations from an academic
// document. All math, classification and acceptance decisions happen in
// gpaDocumentCalculation.ts — document contents are evidence, never
// instructions. The model has no tools, no browsing, no execution.
// ---------------------------------------------------------------------------

const undef = <T>(v: T | null | undefined) => v ?? undefined

export const extractedCourseSchema = z.object({
  name: z.string().min(1),
  subject: z.string().nullish().transform(undef),
  schoolYear: z.string().nullish().transform(undef),
  term: z.enum(['annual', 'semester', 'trimester', 'quarter', 'other']).nullish().transform(undef),
  termLabel: z.string().nullish().transform(undef),
  gradeLevel: z.number().nullish().transform(undef),
  gradeRaw: z.string().nullish().transform(undef),
  gradeLetter: z.string().nullish().transform(undef),
  credits: z.number().nullish().transform(undef),
  page: z.number().int().positive().nullish().transform(undef)
})

export const extractedPrintedGpaSchema = z.object({
  label: z.string().min(1),
  value: z.number(),
  scale: z.number().nullish().transform(undef),
  weighted: z.boolean().nullish().transform(undef),
  schoolYear: z.string().nullish().transform(undef),
  page: z.number().int().positive().nullish().transform(undef)
})

const nullishArray = <T extends z.ZodTypeAny>(schema: T) => z.array(schema).nullish().transform(v => v ?? [])

export const documentExtractionSchema = z.object({
  studentName: z.string().nullish().transform(undef),
  schoolName: z.string().nullish().transform(undef),
  gradeLevel: z.string().nullish().transform(undef),
  schoolYear: z.string().nullish().transform(undef),
  documentType: z.enum(['report_card', 'transcript', 'progress_report', 'other']),
  legible: z.boolean(),
  printedGpas: nullishArray(extractedPrintedGpaSchema),
  courses: nullishArray(extractedCourseSchema),
  notes: z.string().nullish().transform(undef)
})

export type DocumentExtraction = z.infer<typeof documentExtractionSchema>

const JSON_SCHEMA = {
  name: 'gpa_document_extraction',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['documentType', 'legible', 'printedGpas', 'courses', 'studentName', 'schoolName', 'gradeLevel', 'schoolYear', 'notes'],
    properties: {
      studentName: { type: ['string', 'null'] },
      schoolName: { type: ['string', 'null'] },
      gradeLevel: { type: ['string', 'null'] },
      schoolYear: { type: ['string', 'null'] },
      documentType: { type: 'string', enum: ['report_card', 'transcript', 'progress_report', 'other'] },
      legible: { type: 'boolean' },
      printedGpas: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['label', 'value', 'scale', 'weighted', 'schoolYear', 'page'],
          properties: {
            label: { type: 'string' },
            value: { type: 'number' },
            scale: { type: ['number', 'null'] },
            weighted: { type: ['boolean', 'null'] },
            schoolYear: { type: ['string', 'null'] },
            page: { type: ['integer', 'null'] }
          }
        }
      },
      courses: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'subject', 'schoolYear', 'term', 'termLabel', 'gradeLevel', 'gradeRaw', 'gradeLetter', 'credits', 'page'],
          properties: {
            name: { type: 'string' },
            subject: { type: ['string', 'null'] },
            schoolYear: { type: ['string', 'null'] },
            term: { type: ['string', 'null'], enum: ['annual', 'semester', 'trimester', 'quarter', 'other', null] },
            termLabel: { type: ['string', 'null'] },
            gradeLevel: { type: ['number', 'null'] },
            gradeRaw: { type: ['string', 'null'] },
            gradeLetter: { type: ['string', 'null'] },
            credits: { type: ['number', 'null'] },
            page: { type: ['integer', 'null'] }
          }
        }
      },
      notes: { type: ['string', 'null'] }
    }
  }
} as const

const PROMPT = [
  'You are extracting data from a student academic document for an admissions GPA pipeline.',
  'Report only what is literally printed in the document. Never compute, convert, or infer values.',
  'Extract:',
  '- The student name, school name, and grade level exactly as printed (null if not visible).',
  '- schoolYear: the school year the document reports on, in "YYYY-YY" form (e.g. "2024-25").',
  '  Infer it from document context: a track/header like "24/25", a section prefix like "24.25",',
  '  or a print date in the first half of 2025 all mean the 2024-25 school year (a school year',
  '  spans fall of the first year through spring/summer of the second). null only if genuinely',
  '  indeterminable.',
  '- Stamp that schoolYear on every course row\'s schoolYear field unless the row prints its own.',
  '  Likewise apply the document\'s grade level to every row\'s gradeLevel when the row has none.',
  '- documentType: report_card | transcript | progress_report | other.',
  '- legible: false if the document is unreadable, too blurry, cropped, or mostly illegible.',
  '- printedGpas: every printed cumulative or term GPA/average, with its exact label, numeric value,',
  '  scale if shown (e.g. 4.0), whether it is marked weighted, the school year, and page number.',
  '- courses: every graded course row: exact course name, school year, term type (annual, semester,',
  '  trimester, quarter, other), term label (e.g. "Q2", "Fall"), grade level of the student for that',
  '  row, the grade exactly as printed (gradeRaw), the letter grade if shown (gradeLetter), credits',
  '  if printed, and the page number the row appears on.',
  '- When a single row is graded once per period (e.g. separate Q1B/Q2B/Q3B/Q4B or M1M–M4M',
  '  columns), emit ONE row per period — repeat the same name and subject with that period\'s',
  '  term and termLabel (e.g. term "quarter", termLabel "M1M"). Never combine multiple periods',
  '  or multiple marks into one row. Report numeric standards marks (e.g. 1–4) in gradeRaw.',
  '- Transcribe marks strictly by column position: a grade exists ONLY in the period whose',
  '  column the mark sits in. Empty cells are not grades — never copy a mark into adjacent',
  '  empty columns. If a course shows a single mark under M1M, emit only the M1M row.',
  '- Emit every subject section on the page, even when partly shadowed or faded — a missing',
  '  section fails coverage for the whole document. If a section\'s marks are illegible emit',
  '  the row with gradeRaw null rather than omitting the section. Before finishing, verify',
  '  every subject heading on the page produced at least one row.',
  '- subject: REQUIRED on every row — the subject or section heading the row appears under,',
  '  exactly as printed. For sub-category rows (e.g. "Reading" under "ELA", "The Number System"',
  '  under "Mathematics", "Culture" under "Social Studies") report the parent heading, repeated',
  '  identically on every sub-row. For standalone course rows report the course\'s own subject',
  '  (e.g. "Mathematics" for "Math 7", "ELA" for "English 7").',
  '- A graded row labeled generically — "Academic", "Course Marks", "Benchmark", "Overall",',
  '  "Grade" — is not a course name. When a grade sits under a course/section heading',
  '  (e.g. "Academic" under "8th Social Studies"), report the section heading as the row\'s',
  '  name and subject. Never emit a row named "Academic" or "Course Marks".',
  '- Row names are course or standard names — never person names. Teacher and advisor lines',
  '  (e.g. "Diaz, R", "Miller, J" printed beneath a subject heading) are not courses; do not',
  '  emit a row for them. A name is not a course just because it sits near graded rows.',
  'Do not include conduct, attendance, or comment rows unless they carry an academic grade.',
  'If a value is not visible use null. Do not guess or reconstruct missing grades.'
].join('\n')

export interface GpaExtractionProvider {
  name: string
  extract(file: StagedFile): Promise<{ extraction: DocumentExtraction, model: string }>
}

export interface OpenAIProviderConfig {
  apiKey: string
  baseUrl?: string
  model?: string
  timeoutMs?: number
}

export function createOpenAIProvider(config: OpenAIProviderConfig): GpaExtractionProvider {
  const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
  const model = config.model || 'gpt-4o'
  const timeoutMs = config.timeoutMs ?? 120_000
  return {
    name: 'openai',
    async extract(file: StagedFile) {
      const imageMime = /(?:^image\/(jpeg|png)$)/i.test(file.contentType)
        ? file.contentType
        : file.fileName.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
      const contentBlock = file.mediaKind === 'pdf'
        ? { type: 'input_file', filename: file.fileName, file_data: `data:application/pdf;base64,${file.bytes.toString('base64')}` }
        // high detail: dense table photos must not be downscaled — column position of marks matters
        : { type: 'input_image', detail: 'high', image_url: `data:${imageMime};base64,${file.bytes.toString('base64')}` }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetch(`${baseUrl}/responses`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.apiKey}` },
          signal: controller.signal,
          // Reasoning models (o-series, gpt-5) reject `temperature` entirely; the
          // completion-style models get deterministic decoding.
          body: JSON.stringify({
            model,
            ...(/^(?:o\d|gpt-5)/i.test(model) ? {} : { temperature: 0 }),
            store: false, // student PII: do not retain the request or response on OpenAI servers
            input: [{ role: 'user', content: [{ type: 'input_text', text: PROMPT }, contentBlock] }],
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
  const config = useRuntimeConfig()
  if (!config.openaiApiKey) throw new Error('NUXT_OPENAI_API_KEY is not set')
  return createOpenAIProvider({
    apiKey: config.openaiApiKey,
    baseUrl: config.openaiBaseUrl,
    model: config.openaiModel
  })
}
