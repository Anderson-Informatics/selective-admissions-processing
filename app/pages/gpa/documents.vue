<script setup lang="ts">
import type { SelectItem, TableColumn } from '@nuxt/ui'

interface Cycle { _id: string, year: string, name: string, active: boolean }

interface RunRow {
  _id: string
  submissionId: string
  submissionIdInt?: number
  state: string
  revision: number
  extraction?: { studentName?: string, schoolName?: string }
  results?: { scope: string, value?: number | null, coverageYears?: number, complete?: boolean }[]
  issues?: { code: string, severity: string }[]
  updatedAt?: string
}

interface RunDoc {
  _id: string
  submissionId: string
  submissionIdInt?: number
  state: string
  revision: number
  extraction?: Record<string, unknown>
  results?: { scope: string, method?: string, value?: number | null, coverageYears?: number, complete?: boolean }[]
  issues?: { code: string, severity: string, message?: string }[]
  printedGpas?: { label: string, value: number, scale?: number, weighted?: boolean, schoolYear?: string }[]
  courses?: Record<string, unknown>[]
  files?: { entryId: string, fileId: string, fileName: string, fileSizeBytes?: number }[]
}

interface RunDetail {
  run: RunDoc
  submission?: { submissionIdInt?: number, mappedFields?: Record<string, string> }
  gpa?: { resolvedCumulativeGpa?: number | null, resolvedSource?: string | null }
  revisions?: Record<string, unknown>[]
}

const { data: cycles } = await useFetch<Cycle[]>('/api/cycles')
const selectedCycleId = ref('')
watchEffect(() => {
  const active = cycles.value?.find(c => c.active)
  if (active && !selectedCycleId.value) {
    selectedCycleId.value = active._id
  }
})

const stateItems: SelectItem[] = [
  { label: 'Needs review', value: 'needs_review' },
  { label: 'Proposed', value: 'proposed' },
  { label: 'Accepted', value: 'accepted' },
  { label: 'Rejected', value: 'rejected' },
  { label: 'Stale', value: 'stale' },
  { label: 'All states', value: 'all' }
]
const selectedState = ref('needs_review')
const searchInput = ref('')
const search = ref('')
const page = ref(1)
const limit = 50

watch([selectedCycleId, selectedState, search], () => {
  page.value = 1
})

const requestFetch = useRequestFetch()
const { data, status, refresh } = useAsyncData<{
  records: RunRow[]
  total: number
  counts: Record<string, number>
}>('gpa-document-runs', (_nuxtApp, { signal }) => {
  if (!selectedCycleId.value) return Promise.resolve({ records: [], total: 0, counts: {} })
  return requestFetch('/api/gpa/documents', {
    signal,
    query: {
      cycleId: selectedCycleId.value,
      state: selectedState.value === 'all' ? '' : selectedState.value,
      search: search.value,
      page: page.value,
      limit
    }
  })
}, { watch: [selectedCycleId, selectedState, search, page] })

const stateColors: Record<string, string> = {
  proposed: 'info', needs_review: 'warning', accepted: 'success', rejected: 'error', stale: 'neutral', error: 'error', processing: 'info'
}

const columns: TableColumn<RunRow>[] = [
  { accessorKey: 'submissionIdInt', header: 'Sub ID' },
  { accessorKey: 'extraction.studentName', header: 'Student (document)' },
  { accessorKey: 'state', header: 'State' },
  { accessorKey: 'core', header: 'Core GPA' },
  { accessorKey: 'coverage', header: 'Coverage' },
  { accessorKey: 'issues', header: 'Issues' },
  { accessorKey: 'revision', header: 'Rev' },
  { accessorKey: 'updatedAt', header: 'Updated' }
]

function coreGpa(row: RunRow) {
  const core = row.results?.find(r => r.scope === 'core')
  return core?.value != null ? core.value.toFixed(2) : '—'
}
function coverage(row: RunRow) {
  const core = row.results?.find(r => r.scope === 'core')
  return core?.coverageYears != null ? `${core.coverageYears.toFixed(2)} yr` : '—'
}
function issueSummary(row: RunRow) {
  const issues = row.issues || []
  const blocking = issues.filter(i => i.severity === 'blocking').length
  const warnings = issues.filter(i => i.severity === 'warning').length
  if (!issues.length) return '—'
  return [blocking ? `${blocking} blocking` : '', warnings ? `${warnings} warning` : ''].filter(Boolean).join(', ')
}

// ---------------------------------------------------------------------------
// Detail panel
// ---------------------------------------------------------------------------
const detail = ref<RunDetail | null>(null)
const detailOpen = ref(false)
const detailLoading = ref(false)
const decisionPending = ref(false)
const rationale = ref('')
const correctedGpa = ref<number | null>(null)
const toast = useToast()

async function openDetail(row: RunRow) {
  detailLoading.value = true
  detailOpen.value = true
  try {
    detail.value = await requestFetch(`/api/gpa/documents/${row._id}`)
    correctedGpa.value = null
    rationale.value = ''
  } finally {
    detailLoading.value = false
  }
}

async function decide(action: 'accept' | 'reject' | 'retry') {
  if (!detail.value) return
  decisionPending.value = true
  try {
    const result = await requestFetch<{ status: string, cumulativeGpa?: number, multiplier?: number }>(`/api/gpa/documents/${detail.value.run._id}/decision`, {
      method: 'POST',
      body: { action, rationale: rationale.value || undefined, correctedGpa: correctedGpa.value ?? undefined }
    })
    toast.add({ title: action === 'accept' ? `Accepted (GPA ${result.cumulativeGpa?.toFixed(2)}, ×${result.multiplier})` : action === 'reject' ? 'Rejected' : 'Retry queued' })
    detailOpen.value = false
    await refresh()
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    toast.add({ title: (error as { data?: { statusMessage?: string } })?.data?.statusMessage || message, color: 'error' })
  } finally {
    decisionPending.value = false
  }
}

function fileUrl(file: { entryId: string, fileId: string }) {
  const submissionId = detail.value?.run?.submissionId || ''
  return `/api/gpa/documents/file?entryId=${encodeURIComponent(file.entryId)}&fileId=${encodeURIComponent(file.fileId)}&submissionId=${encodeURIComponent(submissionId)}`
}
</script>

<template>
  <div class="p-6 space-y-4">
    <PageHeader
      title="GPA Documents"
      help="gpaDocuments"
    />

    <div class="flex flex-wrap items-center gap-3">
      <USelect
        v-model="selectedCycleId"
        :items="cycles?.map(c => ({ label: c.name, value: c._id })) || []"
        class="w-64"
        placeholder="Cycle"
      />
      <USelect
        v-model="selectedState"
        :items="stateItems"
        class="w-48"
      />
      <UInput
        v-model="searchInput"
        placeholder="Search name or submission ID"
        class="w-72"
        @keyup.enter="search = searchInput"
      />
      <UButton
        label="Search"
        @click="search = searchInput"
      />
      <UButton
        label="Refresh"
        variant="soft"
        icon="i-lucide-refresh-cw"
        @click="refresh()"
      />
    </div>

    <div
      v-if="data?.counts"
      class="flex flex-wrap gap-2 text-xs"
    >
      <UBadge
        v-for="(count, state) in data.counts"
        :key="state"
        :color="(stateColors[state] as any) || 'neutral'"
        variant="subtle"
      >
        {{ state }}: {{ count }}
      </UBadge>
    </div>

    <UTable
      :data="data?.records || []"
      :columns="columns"
      :loading="status === 'pending'"
      @select="(_e, row) => openDetail(row.original)"
    >
      <template #state-cell="{ row }">
        <UBadge
          :color="(stateColors[row.original.state] as any) || 'neutral'"
          variant="subtle"
        >
          {{ row.original.state }}
        </UBadge>
      </template>
      <template #core-cell="{ row }">
        {{ coreGpa(row.original) }}
      </template>
      <template #coverage-cell="{ row }">
        {{ coverage(row.original) }}
      </template>
      <template #issues-cell="{ row }">
        {{ issueSummary(row.original) }}
      </template>
      <template #updatedAt-cell="{ row }">
        {{ row.original.updatedAt ? new Date(row.original.updatedAt).toLocaleDateString() : '—' }}
      </template>
    </UTable>

    <div class="flex items-center justify-between text-sm text-muted">
      <span>{{ data?.total || 0 }} runs</span>
      <UPagination
        v-model:page="page"
        :total="data?.total || 0"
        :items-per-page="limit"
      />
    </div>

    <USlideover
      v-model:open="detailOpen"
      :ui="{ content: 'w-full sm:max-w-3xl' }"
      title="GPA document review"
    >
      <template #body>
        <div
          v-if="detailLoading"
          class="p-8 text-center text-muted"
        >
          Loading…
        </div>
        <div
          v-else-if="detail"
          class="space-y-6"
        >
          <section class="grid grid-cols-2 gap-3 text-sm">
            <div><span class="text-muted">Submission:</span> {{ detail.run.submissionIdInt || detail.run.submissionId }}</div>
            <div><span class="text-muted">Applicant:</span> {{ detail.submission?.mappedFields?.FullName || [detail.submission?.mappedFields?.FirstName, detail.submission?.mappedFields?.LastName].filter(Boolean).join(' ') }}</div>
            <div><span class="text-muted">Doc student:</span> {{ detail.run.extraction?.studentName || '—' }}</div>
            <div><span class="text-muted">Doc school:</span> {{ detail.run.extraction?.schoolName || '—' }}</div>
            <div><span class="text-muted">Doc grade level:</span> {{ detail.run.extraction?.gradeLevel || '—' }}</div>
            <div><span class="text-muted">Document type:</span> {{ detail.run.extraction?.documentType || '—' }}</div>
            <div><span class="text-muted">Provider:</span> {{ detail.run.extraction?.provider }} {{ detail.run.extraction?.model }}</div>
            <div><span class="text-muted">Current GPA:</span> {{ detail.gpa?.resolvedCumulativeGpa ?? '—' }} ({{ detail.gpa?.resolvedSource || 'none' }})</div>
          </section>

          <section>
            <h3 class="font-semibold mb-2">
              Results
            </h3>
            <div
              v-for="result in detail.run.results"
              :key="result.scope"
              class="text-sm border rounded p-2 mb-1"
            >
              <b>{{ result.scope }}</b>: {{ result.value != null ? result.value.toFixed(3) : '—' }}
              · method {{ result.method || '—' }} · coverage {{ result.coverageYears?.toFixed(2) }} yr
              · {{ result.complete ? 'complete' : 'incomplete' }}
            </div>
          </section>

          <section v-if="detail.run.issues?.length">
            <h3 class="font-semibold mb-2">
              Issues
            </h3>
            <div
              v-for="(item, i) in detail.run.issues"
              :key="i"
              class="text-sm flex gap-2 py-0.5"
            >
              <UBadge
                :color="item.severity === 'blocking' ? 'error' : item.severity === 'warning' ? 'warning' : 'neutral'"
                variant="subtle"
              >
                {{ item.severity }}
              </UBadge>
              <span><code class="text-xs">{{ item.code }}</code> — {{ item.message }}</span>
            </div>
          </section>

          <section v-if="detail.run.printedGpas?.length">
            <h3 class="font-semibold mb-2">
              Printed GPA candidates
            </h3>
            <div
              v-for="(g, i) in detail.run.printedGpas"
              :key="i"
              class="text-sm"
            >
              {{ g.label }}: {{ g.value }}{{ g.scale ? ` / ${g.scale}` : '' }}{{ g.weighted ? ' (weighted)' : '' }}{{ g.schoolYear ? ` · ${g.schoolYear}` : '' }}
            </div>
          </section>

          <section>
            <h3 class="font-semibold mb-2">
              Course rows ({{ detail.run.courses?.length || 0 }})
            </h3>
            <table class="w-full text-xs border-collapse">
              <thead>
                <tr class="text-left text-muted">
                  <th class="p-1">
                    Course
                  </th><th class="p-1">
                    Year
                  </th><th class="p-1">
                    Term
                  </th><th class="p-1">
                    Grade
                  </th><th class="p-1">
                    Pts
                  </th><th class="p-1">
                    Wt
                  </th><th class="p-1">
                    Class
                  </th><th class="p-1">
                    Note
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(c, i) in detail.run.courses"
                  :key="i"
                  class="border-t"
                >
                  <td class="p-1">
                    {{ c.name }}
                  </td>
                  <td class="p-1">
                    {{ c.schoolYear || '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.termLabel || c.term || '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.gradeLetter || c.gradeRaw || '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.gradePoints ?? '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.weight?.toFixed(2) ?? '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.classification || '—' }}
                  </td>
                  <td class="p-1 text-muted">
                    {{ c.excludeReason || (c.duplicate ? 'duplicate' : '') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section>
            <h3 class="font-semibold mb-2">
              Source files
            </h3>
            <div
              v-for="file in detail.run.files"
              :key="file.fileId"
              class="text-sm"
            >
              <a
                :href="fileUrl(file)"
                target="_blank"
                class="text-primary underline"
              >{{ file.fileName }}</a>
              <span class="text-muted"> ({{ Math.round((file.fileSizeBytes || 0) / 1024) }} KB)</span>
            </div>
          </section>

          <section class="space-y-3 border-t pt-4">
            <UInput
              v-model.number="correctedGpa"
              type="number"
              step="0.01"
              min="0"
              max="4.3"
              placeholder="Corrected GPA (optional)"
              class="w-56"
            />
            <UTextarea
              v-model="rationale"
              placeholder="Rationale (optional)"
              :rows="2"
            />
            <div class="flex gap-2">
              <UButton
                label="Accept"
                color="success"
                :loading="decisionPending"
                :disabled="detail.run.state === 'accepted'"
                @click="decide('accept')"
              />
              <UButton
                label="Reject"
                color="error"
                variant="soft"
                :loading="decisionPending"
                :disabled="detail.run.state === 'rejected'"
                @click="decide('reject')"
              />
              <UButton
                label="Retry extraction"
                variant="soft"
                :loading="decisionPending"
                @click="decide('retry')"
              />
            </div>
          </section>
        </div>
      </template>
    </USlideover>
  </div>
</template>
