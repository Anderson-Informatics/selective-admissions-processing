import { waitForSubmittableRequestSlot } from './submittableRateLimit'

export interface SubmittableReviewStage {
  reviewStageId: string
  stageName: string
  type: string
  formId?: string
  stageOrder?: number
}

export interface SubmittableProject {
  projectId: string
  name: string
  initialFormId?: string
  internalFormId?: string
  eligibilityFormId?: string
  reviewStages: SubmittableReviewStage[]
}

export interface SubmittableFormField {
  formFieldId: string
  label: string
  fieldType: string
  isRequired?: boolean
  options?: { formOptionId: string, label: string }[]
}

export interface SubmittableForm {
  formId: string
  formType?: string
  name: string
  fields: SubmittableFormField[]
}

export interface SubmittableFormListItem {
  formId: string
  formType?: string
  name: string
}

export interface SubmittableLabel {
  labelId: string
  name: string
}

export interface SubmittableTeamMember {
  userId: string
  email: string
  firstName?: string
  lastName?: string
}

export interface SubmittableFormEntry {
  formType: string
  entry: {
    submissionId: string
    projectId?: string
    stageId?: string
    reviewerId?: string
    score?: number
    isAssigned?: boolean
    entryVersionId?: string
    entryId: string
    formId: string
    status: string
    completedAt?: string
    createdBy?: string
    createdAt?: string
    openedForEditingAt?: string
    fieldData: unknown[]
  }
}

export interface SubmittableSubmissionListItem {
  submissionId: string
  projectId?: string
  reviewStageId?: string
  status?: string
  labels?: string[]
}

export interface SubmittableClientConfig {
  apiKey: string
  baseUrl?: string
  v3BaseUrl?: string
}

function getAuthHeader(apiKey?: string): string {
  const key = apiKey || useRuntimeConfig().submittableApiKey
  if (!key) {
    throw new Error('NUXT_SUBMITTABLE_API_KEY is not set')
  }

  if (key.startsWith('Basic ')) {
    return key
  }

  try {
    const decoded = atob(key)
    if (decoded.endsWith(':')) {
      return `Basic ${key}`
    }
  } catch {
    // fall through
  }

  return `Basic ${btoa(`${key}:`)}`
}

const maxRateLimitRetries = 3

function getRetryAfterMs(response: Response): number | undefined {
  const retryAfter = response.headers.get('Retry-After')
  if (!retryAfter) return undefined

  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)

  const retryAt = Date.parse(retryAfter)
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

export async function submittableRequest<T>(path: string, options: RequestInit = {}, clientConfig?: SubmittableClientConfig): Promise<T> {
  const runtimeConfig = clientConfig ? undefined : useRuntimeConfig()
  const baseUrl = clientConfig?.baseUrl || runtimeConfig?.submittableBaseUrl || 'https://submittable-api.submittable.com/v4'
  const url = `${baseUrl}${path}`
  const requestOptions: RequestInit = {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Authorization': getAuthHeader(clientConfig?.apiKey),
      ...options.headers
    }
  }

  for (let attempt = 0; ; attempt += 1) {
    await waitForSubmittableRequestSlot()
    const response = await fetch(url, requestOptions)

    if (response.status === 429 && attempt < maxRateLimitRetries) {
      const retryAfterMs = getRetryAfterMs(response)
      const backoffMs = Math.min(500 * (2 ** attempt), 8000) + Math.random() * 250
      await response.body?.cancel()
      await sleep(retryAfterMs ?? backoffMs)
      continue
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`Submittable API error ${response.status}: ${response.statusText} ${text.slice(0, 200)}`)
    }

    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  }
}

export async function fetchProjects(clientConfig?: SubmittableClientConfig): Promise<SubmittableProject[]> {
  const projects: SubmittableProject[] = []
  let continuationToken: string | undefined

  do {
    const params = new URLSearchParams()
    if (!continuationToken) {
      params.set('size', '50')
    } else {
      params.set('continuationToken', continuationToken)
    }

    const data = await submittableRequest<{ items: SubmittableProject[], continuationToken?: string }>(`/projects?${params.toString()}`, {}, clientConfig)
    projects.push(...(data.items || []).map(project => ({
      ...project,
      initialFormId: project.initialFormId,
      internalFormId: project.internalFormId,
      eligibilityFormId: project.eligibilityFormId
    })))
    continuationToken = data.continuationToken
  } while (continuationToken)

  return projects
}

export async function fetchForm(formId: string, clientConfig?: SubmittableClientConfig): Promise<SubmittableForm> {
  const data = await submittableRequest<unknown>(`/forms/${formId}`, {}, clientConfig)
  const formData = data as { formId: string, formType?: string, name: string, fields: unknown[] }
  return {
    formId: formData.formId,
    formType: formData.formType,
    name: formData.name,
    fields: (formData.fields || []).map((field: unknown) => {
      const f = field as { formFieldId: string, label: string, fieldType: string, isRequired?: boolean, options?: unknown[] }
      return {
        formFieldId: f.formFieldId,
        label: f.label,
        fieldType: f.fieldType,
        isRequired: f.isRequired,
        options: (f.options || []).map((option: unknown) => {
          const o = option as { formOptionId: string, label: string }
          return { formOptionId: o.formOptionId, label: o.label }
        })
      }
    })
  }
}

export async function fetchForms(clientConfig?: SubmittableClientConfig): Promise<SubmittableFormListItem[]> {
  const forms: SubmittableFormListItem[] = []
  let continuationToken: string | undefined

  do {
    const params = new URLSearchParams()
    if (!continuationToken) {
      params.set('size', '500')
    } else {
      params.set('continuationToken', continuationToken)
    }

    const data = await submittableRequest<{ items: SubmittableFormListItem[], continuationToken?: string }>(`/forms?${params.toString()}`, {}, clientConfig)
    forms.push(...(data.items || []))
    continuationToken = data.continuationToken
  } while (continuationToken)

  return forms
}

export async function fetchLabels(clientConfig?: SubmittableClientConfig): Promise<SubmittableLabel[]> {
  const labels: SubmittableLabel[] = []
  let continuationToken: string | undefined

  do {
    const params = new URLSearchParams()
    if (!continuationToken) {
      params.set('size', '500')
    } else {
      params.set('continuationToken', continuationToken)
    }

    const data = await submittableRequest<{ items: SubmittableLabel[], continuationToken?: string }>(`/labels?${params.toString()}`, {}, clientConfig)
    labels.push(...(data.items || []))
    continuationToken = data.continuationToken
  } while (continuationToken)

  return labels
}

export async function fetchTeam(clientConfig?: SubmittableClientConfig): Promise<SubmittableTeamMember[]> {
  const data = await submittableRequest<{ teamMembers: SubmittableTeamMember[] }>('/organizations/team', {}, clientConfig)
  return data.teamMembers || []
}

function labelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((label) => {
    if (typeof label === 'string') return label
    if (label && typeof label === 'object' && typeof label.labelId === 'string') return label.labelId
    throw new Error('Invalid Submittable submission label response')
  })
}

export async function addSubmissionLabel(submissionId: string, labelId: string, clientConfig?: SubmittableClientConfig): Promise<void> {
  await submittableRequest<unknown>(`/submissions/${encodeURIComponent(submissionId)}/labels/${encodeURIComponent(labelId)}`, { method: 'PUT' }, clientConfig)
}

export async function removeSubmissionLabel(submissionId: string, labelId: string, clientConfig?: SubmittableClientConfig): Promise<void> {
  await submittableRequest<unknown>(`/submissions/${encodeURIComponent(submissionId)}/labels/${encodeURIComponent(labelId)}`, { method: 'DELETE' }, clientConfig)
}

/** Returns the submitted IDs that Submittable did not echo back as labeled (may already have the label). */
export async function addSubmissionLabelBulk(submissionIds: string[], labelId: string, clientConfig?: SubmittableClientConfig): Promise<string[]> {
  const uniqueIds = [...new Set(submissionIds)]
  const unapplied: string[] = []
  for (let index = 0; index < uniqueIds.length; index += 500) {
    const batch = uniqueIds.slice(index, index + 500)
    const result = await submittableRequest<{ submissionIds?: string[] | null }>(
      '/submissions/labels',
      { method: 'PUT', body: JSON.stringify({ labelId, submissionIds: batch }) },
      clientConfig
    )
    const applied = new Set(result?.submissionIds || [])
    unapplied.push(...batch.filter(id => !applied.has(id)))
  }
  return unapplied
}

export async function moveSubmissionsToStage(reviewStageId: string, submissionIds: string[], clientConfig?: SubmittableClientConfig): Promise<void> {
  const uniqueIds = [...new Set(submissionIds)]
  for (let index = 0; index < uniqueIds.length; index += 500) {
    await submittableRequest<unknown>(
      '/submissions/review_stage',
      { method: 'PUT', body: JSON.stringify({ reviewStageId, submissionIds: uniqueIds.slice(index, index + 500) }) },
      clientConfig
    )
  }
}

export async function moveSubmissionToStage(submissionId: string, stageId: string, clientConfig?: SubmittableClientConfig): Promise<string | undefined> {
  const result = await submittableRequest<{ stageName?: string }>(
    `/submissions/${encodeURIComponent(submissionId)}/stage/${encodeURIComponent(stageId)}`,
    { method: 'PUT' },
    clientConfig
  )
  return result?.stageName
}

export async function assignSubmissionReviewers(
  input: { submissionIds: string[], assignTeamMemberUserIds?: string[], unAssignTeamMemberUserIds?: string[] },
  clientConfig?: SubmittableClientConfig
): Promise<void> {
  const uniqueIds = [...new Set(input.submissionIds)]
  for (let index = 0; index < uniqueIds.length; index += 500) {
    await submittableRequest<unknown>(
      '/submissions/assignments',
      {
        method: 'PUT',
        body: JSON.stringify({
          submissionIds: uniqueIds.slice(index, index + 500),
          assignTeamMemberUserIds: input.assignTeamMemberUserIds || [],
          unAssignTeamMemberUserIds: input.unAssignTeamMemberUserIds || []
        })
      },
      clientConfig
    )
  }
}

interface EditingMessageInput {
  submissionIds: string[]
  internalNote?: string
  subject?: string
  body?: string
}

function editingRequestBody(input: EditingMessageInput, batch: string[]) {
  const hasMessage = Boolean(input.subject?.trim() && input.body?.trim())
  return JSON.stringify({
    internalNote: input.internalNote,
    ...(hasMessage
      ? {
          message: {
            body: input.body,
            subject: input.subject,
            shouldUseOrganizationEmailAsFromAddress: true
          }
        }
      : {}),
    submissionIds: batch
  })
}

export async function openSubmissionsForEditing(
  input: EditingMessageInput,
  clientConfig?: SubmittableClientConfig
): Promise<void> {
  const uniqueIds = [...new Set(input.submissionIds)]
  for (let index = 0; index < uniqueIds.length; index += 500) {
    await submittableRequest<unknown>(
      '/submissions/editing/open',
      { method: 'PUT', body: editingRequestBody(input, uniqueIds.slice(index, index + 500)) },
      clientConfig
    )
  }
}

export async function sendSubmissionMessage(
  input: { submissionIds: string[], subject: string, body: string },
  clientConfig?: SubmittableClientConfig
): Promise<void> {
  const uniqueIds = [...new Set(input.submissionIds)]
  if (!uniqueIds.length) return
  await submittableRequest<unknown>(
    '/submissions/message',
    {
      method: 'POST',
      body: JSON.stringify({
        message: {
          body: input.body,
          subject: input.subject,
          shouldUseOrganizationEmailAsFromAddress: true
        },
        submissionIds: uniqueIds
      })
    },
    clientConfig
  )
}

export async function closeSubmissionsForEditing(
  input: EditingMessageInput,
  clientConfig?: SubmittableClientConfig
): Promise<void> {
  const uniqueIds = [...new Set(input.submissionIds)]
  for (let index = 0; index < uniqueIds.length; index += 500) {
    await submittableRequest<unknown>(
      '/submissions/editing/close',
      { method: 'PUT', body: editingRequestBody(input, uniqueIds.slice(index, index + 500)) },
      clientConfig
    )
  }
}

export async function fetchSubmission(
  submissionId: string,
  clientConfig?: SubmittableClientConfig
): Promise<SubmittableSubmissionListItem> {
  const data = await submittableRequest<unknown>(`/submissions/${submissionId}`, {}, clientConfig)
  const sub = data as { submissionId: string, projectId?: string, reviewStageId?: string, status?: string, submissionStatus?: string, labels?: unknown }
  return {
    submissionId: sub.submissionId,
    projectId: sub.projectId,
    reviewStageId: sub.reviewStageId,
    status: sub.status || sub.submissionStatus,
    labels: labelIds(sub.labels)
  }
}

export async function fetchSubmissionsForProject(
  projectId: string,
  clientConfig?: SubmittableClientConfig
): Promise<SubmittableSubmissionListItem[]> {
  const submissions: SubmittableSubmissionListItem[] = []
  let continuationToken: string | undefined

  do {
    const params = new URLSearchParams()
    if (continuationToken) {
      params.set('continuationToken', continuationToken)
    } else {
      params.set('projectId', projectId)
      params.set('size', '500')
    }

    const data = await submittableRequest<{ items: unknown[], continuationToken?: string }>(`/submissions?${params.toString()}`, {}, clientConfig)
    submissions.push(...(data.items || []).map((item) => {
      const sub = item as SubmittableSubmissionListItem & { submissionStatus?: string }
      return { ...sub, labels: labelIds(sub.labels), status: sub.status || sub.submissionStatus }
    }))
    continuationToken = data.continuationToken
  } while (continuationToken)

  return submissions
}

export async function fetchEntriesForForm(
  formId: string,
  onBatch?: (items: SubmittableFormEntry[], page: number) => Promise<void> | void,
  clientConfig?: SubmittableClientConfig
): Promise<SubmittableFormEntry[]> {
  const entries: SubmittableFormEntry[] = []
  let continuationToken: string | undefined
  let page = 0

  do {
    const params = new URLSearchParams()
    if (!continuationToken) {
      params.set('size', '500')
    } else {
      params.set('continuationToken', continuationToken)
    }

    const data = await submittableRequest<{ items: SubmittableFormEntry[], continuationToken?: string }>(`/entries/forms/${formId}?${params.toString()}`, {}, clientConfig)
    const items = data.items || []
    page += 1

    if (onBatch) {
      await onBatch(items, page)
    } else {
      entries.push(...items)
    }

    continuationToken = data.continuationToken
  } while (continuationToken)

  return onBatch ? [] : entries
}

// ---------------------------------------------------------------------------
// Internal form entries (score write-back)
// ---------------------------------------------------------------------------

export interface SubmittableFieldData {
  formFieldId: string
  fieldType: string
  value?: unknown
  options?: string[]
  [key: string]: unknown
}

export interface SubmissionEntrySummary {
  formType: string
  entryId?: string
  formId?: string
  status?: string
  fieldData?: SubmittableFieldData[]
  entry?: { entryId?: string, formId?: string, fieldData?: SubmittableFieldData[] }
}

export async function fetchSubmissionEntries(
  submissionId: string,
  clientConfig?: SubmittableClientConfig
): Promise<SubmissionEntrySummary[]> {
  const data = await submittableRequest<unknown>(`/entries/submissions/${encodeURIComponent(submissionId)}`, {}, clientConfig)
  const items = (data as { items?: unknown[] })?.items ?? (Array.isArray(data) ? data : [])
  return items as SubmissionEntrySummary[]
}

export async function fetchEntryEditingMetadata(
  entryId: string,
  clientConfig?: SubmittableClientConfig
): Promise<{ entryId: string, formId?: string, submissionId?: string, status?: string }> {
  const data = await submittableRequest<unknown>(`/entries/${encodeURIComponent(entryId)}`, {}, clientConfig)
  const entry = (data as { entry?: Record<string, unknown> })?.entry ?? data as Record<string, unknown>
  return {
    entryId: String(entry.entryId ?? ''),
    formId: entry.formId as string | undefined,
    submissionId: entry.submissionId as string | undefined,
    status: entry.status as string | undefined
  }
}

export async function fetchEntry(
  entryId: string,
  clientConfig?: SubmittableClientConfig
): Promise<{ entryId: string, formId?: string, fieldData: SubmittableFieldData[] }> {
  const data = await submittableRequest<unknown>(`/entries/${encodeURIComponent(entryId)}`, {}, clientConfig)
  const entry = (data as { entry?: Record<string, unknown> })?.entry ?? (data as Record<string, unknown>)
  return {
    entryId: String(entry.entryId ?? entryId),
    formId: entry.formId as string | undefined,
    fieldData: (entry.fieldData || []) as SubmittableFieldData[]
  }
}

export async function updateInternalFormEntry(
  entryId: string,
  fieldData: SubmittableFieldData[],
  clientConfig?: SubmittableClientConfig
): Promise<void> {
  await submittableRequest<unknown>(
    `/entries/${encodeURIComponent(entryId)}`,
    { method: 'PUT', body: JSON.stringify({ formType: 'internal', fieldData }) },
    clientConfig
  )
}

export async function createInternalFormEntry(
  submissionId: string,
  fieldData: SubmittableFieldData[],
  clientConfig?: SubmittableClientConfig
): Promise<{ entryId?: string }> {
  const result = await submittableRequest<{ entryId?: string }>(
    '/entries/internal',
    { method: 'POST', body: JSON.stringify({ submissionId, fieldData }) },
    clientConfig
  )
  return result || {}
}

// ---------------------------------------------------------------------------
// Entry file downloads (document ingestion)
// ---------------------------------------------------------------------------

export async function fetchEntryFileDownloadUrl(
  entryId: string,
  fileId: string,
  clientConfig?: SubmittableClientConfig
): Promise<string> {
  const data = await submittableRequest<{ url?: string }>(
    `/entries/${encodeURIComponent(entryId)}/files/${encodeURIComponent(fileId)}`,
    {},
    clientConfig
  )
  const url = typeof data?.url === 'string' ? data.url : ''
  if (!url) throw new Error('Submittable file response did not include a download URL')
  return url
}

export interface FileDownloadBounds {
  maxBytes: number
  timeoutMs?: number
}

const FILE_HOST_PATTERN = /^[a-z0-9.-]+\.amazonaws\.com$/i

/** Downloads a resolved file URL with SSRF and size bounds. Never forwards Submittable credentials. */
export async function downloadSubmittableFile(
  url: string,
  bounds: FileDownloadBounds
): Promise<{ bytes: Buffer, contentType: string | null, truncated: boolean }> {
  const timeoutMs = bounds.timeoutMs ?? 60_000
  let current = url
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const parsed = new URL(current)
    if (parsed.protocol !== 'https:') throw new Error('File download URL must use https')
    if (!FILE_HOST_PATTERN.test(parsed.hostname) && !/submittable/i.test(parsed.hostname)) {
      throw new Error(`File download host not allowed: ${parsed.hostname}`)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(current, { redirect: 'manual', signal: controller.signal })
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        current = new URL(response.headers.get('location')!, current).toString()
        await response.body?.cancel()
        continue
      }
      if (!response.ok) throw new Error(`File download failed: ${response.status} ${response.statusText}`)
      const chunks: Buffer[] = []
      let received = 0
      let truncated = false
      const reader = response.body?.getReader()
      if (!reader) throw new Error('File download returned no body')
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > bounds.maxBytes) {
          truncated = true
          await reader.cancel()
          break
        }
        chunks.push(Buffer.from(value))
      }
      return { bytes: Buffer.concat(chunks), contentType: response.headers.get('content-type'), truncated }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error('File download exceeded redirect limit')
}

function extractV3SubmissionInt(item: Record<string, unknown>): number | undefined {
  for (const key of ['submissionIdInt', 'submission_id', 'id', 'submissionId']) {
    const value = item[key]
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
      return value
    }
  }
}

export async function convertSubmissionIdsToInts(
  submissionIdInts: number[],
  clientConfig?: SubmittableClientConfig
): Promise<Map<number, string>> {
  const idMap = new Map<number, string>()
  const batchSize = 500

  for (let i = 0; i < submissionIdInts.length; i += batchSize) {
    const batch = submissionIdInts.slice(i, i + batchSize)
    const data = await submittableRequest<Record<string, string>>(
      '/submissions/id/convert/ints',
      { method: 'POST', body: JSON.stringify(batch) },
      clientConfig
    )
    for (const [intStr, submissionId] of Object.entries(data || {})) {
      idMap.set(Number(intStr), submissionId)
    }
  }

  return idMap
}

export async function fetchV3SubmissionInts(
  projectIds: string[],
  clientConfig?: SubmittableClientConfig
): Promise<number[]> {
  const intIds: number[] = []
  const runtimeConfig = clientConfig ? undefined : useRuntimeConfig()
  const apiKey = clientConfig?.apiKey || runtimeConfig?.submittableApiKey
  if (!apiKey) throw new Error('NUXT_SUBMITTABLE_API_KEY is not set')
  const v3ClientConfig: SubmittableClientConfig = {
    apiKey,
    baseUrl: clientConfig?.v3BaseUrl || runtimeConfig?.submittableV3BaseUrl || 'https://submittable-api.submittable.com/v3'
  }

  const projectParams = projectIds.map(id => `Projects.Include=${encodeURIComponent(id)}`).join('&')
  const firstPage = await submittableRequest<{
    items: unknown[]
    totalPages?: number
    totalCount?: number
  }>(`/submissions?page=1&pageSize=100&${projectParams}`, {}, v3ClientConfig)

  const items = [...(firstPage.items || [])]
  const totalPages = firstPage.totalPages ?? (firstPage.totalCount ? Math.ceil(firstPage.totalCount / 100) : 1)

  for (let page = 2; page <= totalPages; page++) {
    const pageData = await submittableRequest<{ items: unknown[] }>(
      `/submissions?page=${page}&pageSize=100&${projectParams}`,
      {},
      v3ClientConfig
    )
    items.push(...(pageData.items || []))
  }

  for (const rawItem of items) {
    const intId = extractV3SubmissionInt(rawItem as Record<string, unknown>)
    if (intId != null) intIds.push(intId)
  }

  return intIds
}
