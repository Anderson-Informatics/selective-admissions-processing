<script setup lang="ts">
import type { SelectItem, TableColumn } from '@nuxt/ui'

interface Cycle { _id: string, year: string, name: string, active: boolean }

interface Assessment { outcome: string, reasons: string[], coverageYears: number, requiredCoverageYears: number }
interface Comparison { machineGpa: number | null, humanGpa: number | null, difference: number | null, absoluteDifference: number | null, reviewId?: string, completedAt?: string, unavailableReason?: string }

interface RunRow {
  assessment?: Assessment
  comparison?: Comparison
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
  assessment?: Assessment
  decisions?: { action: string, actor: string, rationale?: string, at: string }[]
  _id: string
  submissionId: string
  submissionIdInt?: number
  state: string
  revision: number
  extraction?: Record<string, unknown>
  results?: { scope: string, method?: string, value?: number | null, coverageYears?: number, complete?: boolean }[]
  issues?: { code: string, severity: string, message?: string, fileId?: string }[]
  printedGpas?: { label: string, value: number, scale?: number, weighted?: boolean, schoolYear?: string }[]
  courses?: Record<string, unknown>[]
  files?: { entryId: string, fileId: string, fileName: string, fileSizeBytes?: number }[]
}

interface RunDetail {
  run: RunDoc
  submission?: { submissionIdInt?: number, mappedFields?: Record<string, string> }
  comparison?: Comparison
  revisions?: { _id: string, revision: number, state: string, createdAt: string, decisions: { at: string, actor: string, action: string, rationale?: string }[] }[]
}

const { data: cycles } = await useFetch<Cycle[]>('/api/cycles')
const selectedCycleId = ref('')
watchEffect(() => {
  const active = cycles.value?.find(c => c.active)
  if (active && !selectedCycleId.value) {
    selectedCycleId.value = active._id
  }
})

const activeTab = ref('queue')
const tabItems = [
  { label: 'Review queue', value: 'queue' },
  { label: 'Candidates', value: 'candidates' }
]

const stateItems: SelectItem[] = [
  { label: 'Needs review', value: 'needs_review' },
  { label: 'Likely incomplete', value: 'likely_incomplete' },
  { label: 'Appears complete', value: 'appears_complete' },
  { label: 'All assessments', value: 'all' }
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
      assessment: selectedState.value === 'all' ? '' : selectedState.value,
      search: search.value,
      page: page.value,
      limit
    }
  })
}, { watch: [selectedCycleId, selectedState, search, page] })

const stateColors: Record<string, string> = {
  appears_complete: 'success', likely_incomplete: 'error', needs_review: 'warning', stale: 'neutral', error: 'error', analyzed: 'info', processing: 'info'
}
const assessmentLabel = (value?: string) => ({ appears_complete: 'Appears complete', likely_incomplete: 'Likely incomplete', needs_review: 'Needs review' }[value || ''] || 'Legacy / not assessed')
const displayGpa = (value?: number | null) => value == null ? '—' : value.toFixed(3)

const columns: TableColumn<RunRow>[] = [
  { accessorKey: 'submissionIdInt', header: 'Sub ID' },
  { accessorKey: 'extraction.studentName', header: 'Student (document)' },
  { accessorKey: 'state', header: 'Advisory assessment' },
  { accessorKey: 'core', header: 'Machine core GPA' },
  { id: 'human', header: 'Human GPA' },
  { id: 'difference', header: 'Machine − human' },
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
const toast = useToast()

async function openDetail(row: RunRow) {
  detailLoading.value = true
  detailOpen.value = true
  try {
    detail.value = await requestFetch(`/api/gpa/documents/${row._id}`)
    rationale.value = ''
  } finally {
    detailLoading.value = false
  }
}

async function decide(action: 'note' | 'retry') {
  if (!detail.value) return
  decisionPending.value = true
  try {
    await requestFetch(`/api/gpa/documents/${detail.value.run._id}/decision`, {
      method: 'POST',
      body: { action, rationale: rationale.value || undefined }
    })
    toast.add({ title: action === 'note' ? 'Note saved' : 'Retry queued; current assessment retained until replacement' })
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

// ---------------------------------------------------------------------------
// Candidates tab
// ---------------------------------------------------------------------------
interface CandidateRow {
  submissionId: string
  submissionIdInt?: number
  applicationId: string
  applicationName: string
  studentName: string
  eligible: boolean
  reasons: string[]
  fileCount: number
  gpaStatus?: string
  latestRun?: { state: string, assessment?: string, revision: number, coreGpa?: number | null, updatedAt?: string }
}

const candidateSearchInput = ref('')
const candidateSearch = ref('')
const { data: candidates, status: candidatesStatus, refresh: refreshCandidates } = useAsyncData<{
  records: CandidateRow[]
  total: number
  eligible: number
}>('gpa-document-candidates', (_nuxtApp, { signal }) => {
  if (!selectedCycleId.value || activeTab.value !== 'candidates') return Promise.resolve({ records: [], total: 0, eligible: 0 })
  return requestFetch('/api/gpa/documents/candidates', {
    signal,
    query: { cycleId: selectedCycleId.value, search: candidateSearch.value }
  })
}, { watch: [selectedCycleId, activeTab, candidateSearch] })

const candidateColumns: TableColumn<CandidateRow>[] = [
  { id: 'select', header: '', enableSorting: false },
  { accessorKey: 'submissionIdInt', header: 'Sub ID' },
  { accessorKey: 'studentName', header: 'Applicant' },
  { accessorKey: 'applicationName', header: 'Application' },
  { accessorKey: 'fileCount', header: 'Files' },
  { id: 'scope', header: 'Scope' },
  { id: 'latestRun', header: 'Latest run' },
  { accessorKey: 'gpaStatus', header: 'Official GPA status' }
]

const selectedIds = ref<Set<string>>(new Set())
watch([selectedCycleId, candidateSearch], () => {
  selectedIds.value = new Set()
})

function isSelected(row: CandidateRow) {
  return selectedIds.value.has(row.submissionId)
}
function toggleCandidate(row: CandidateRow) {
  const next = new Set(selectedIds.value)
  if (next.has(row.submissionId)) next.delete(row.submissionId)
  else next.add(row.submissionId)
  selectedIds.value = next
}
const eligibleRecords = computed(() => (candidates.value?.records || []).filter(r => r.eligible))
const allEligibleSelected = computed(() => eligibleRecords.value.length > 0 && eligibleRecords.value.every(r => selectedIds.value.has(r.submissionId)))
function toggleAllEligible() {
  if (allEligibleSelected.value) {
    selectedIds.value = new Set()
    return
  }
  selectedIds.value = new Set(eligibleRecords.value.map(r => r.submissionId))
}

const candidatesDryRun = ref(false)
const launching = ref(false)
async function processCandidates(ids: string[]) {
  if (!ids.length) return
  launching.value = true
  try {
    await requestFetch('/api/jobs', {
      method: 'POST',
      body: {
        type: 'gpa_documents_process',
        cycleId: selectedCycleId.value,
        payload: { submissionIds: ids, dryRun: candidatesDryRun.value }
      }
    })
    toast.add({ title: `Queued GPA document processing for ${ids.length} submission${ids.length === 1 ? '' : 's'}`, color: 'success' })
    selectedIds.value = new Set()
  } catch (error: unknown) {
    const message = (error as { data?: { statusMessage?: string } })?.data?.statusMessage || 'Failed to queue job'
    toast.add({ title: message, color: 'error' })
  } finally {
    launching.value = false
  }
}

function scopeLabel(row: CandidateRow) {
  if (row.eligible) return 'eligible'
  return row.reasons.join('; ')
}
</script>

<template>
  <div class="p-6 space-y-4">
    <PageHeader
      title="GPA Documents"
      help="gpaDocuments"
    />

    <UAlert
      title="Advisory only"
      description="Document findings and machine GPA comparisons never change official GPA records, completeness status, scores, labels, or routing. Appears complete is not a verification of document validity."
      color="info"
      variant="subtle"
    />
    <div class="flex flex-wrap items-center gap-3">
      <USelect
        v-model="selectedCycleId"
        :items="cycles?.map(c => ({ label: c.name, value: c._id })) || []"
        class="w-64"
        placeholder="Cycle"
      />
      <UTabs
        v-model="activeTab"
        :items="tabItems"
        :content="false"
      />
      <template v-if="activeTab === 'queue'">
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
      </template>
      <template v-else>
        <UInput
          v-model="candidateSearchInput"
          placeholder="Search name or submission ID"
          class="w-72"
          @keyup.enter="candidateSearch = candidateSearchInput"
        />
        <UButton
          label="Search"
          @click="candidateSearch = candidateSearchInput"
        />
        <UCheckbox
          v-model="candidatesDryRun"
          label="Dry run"
        />
        <UButton
          :label="`Process selected (${selectedIds.size})`"
          :loading="launching"
          :disabled="!selectedIds.size || !selectedCycleId"
          @click="processCandidates([...selectedIds])"
        />
        <UButton
          :label="`Process all eligible (${candidates?.eligible ?? 0})`"
          color="neutral"
          variant="outline"
          :loading="launching"
          :disabled="!candidates?.eligible || !selectedCycleId"
          @click="processCandidates(eligibleRecords.map(r => r.submissionId))"
        />
        <UButton
          label="Refresh"
          variant="soft"
          icon="i-lucide-refresh-cw"
          @click="refreshCandidates()"
        />
      </template>
    </div>

    <div
      v-if="activeTab === 'queue' && data?.counts"
      class="flex flex-wrap gap-2 text-xs"
    >
      <UBadge
        v-for="(count, state) in data.counts"
        :key="state"
        :color="(stateColors[state] as any) || 'neutral'"
        variant="subtle"
      >
        {{ assessmentLabel(String(state)) }}: {{ count }}
      </UBadge>
    </div>

    <UTable
      v-if="activeTab === 'queue'"
      :data="data?.records || []"
      :columns="columns"
      :loading="status === 'pending'"
      @select="(_e, row) => openDetail(row.original)"
    >
      <template #state-cell="{ row }">
        <UBadge
          :color="(stateColors[row.original.assessment?.outcome || ''] as any) || 'neutral'"
          variant="subtle"
        >
          {{ assessmentLabel(row.original.assessment?.outcome) }}{{ row.original.state === 'stale' ? ' (stale)' : '' }}
        </UBadge>
      </template>
      <template #core-cell="{ row }">
        {{ coreGpa(row.original) }}
      </template>
      <template #human-cell="{ row }">
        {{ displayGpa(row.original.comparison?.humanGpa) }}
      </template>
      <template #difference-cell="{ row }">
        {{ displayGpa(row.original.comparison?.difference) }}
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

    <UTable
      v-else
      :data="candidates?.records || []"
      :columns="candidateColumns"
      :loading="candidatesStatus === 'pending'"
    >
      <template #select-cell="{ row }">
        <UCheckbox
          :model-value="isSelected(row.original)"
          :disabled="!row.original.eligible"
          @update:model-value="toggleCandidate(row.original)"
        />
      </template>
      <template #fileCount-cell="{ row }">
        {{ row.original.fileCount || '—' }}
      </template>
      <template #scope-cell="{ row }">
        <UBadge
          v-if="row.original.eligible"
          color="success"
          variant="subtle"
          label="eligible"
        />
        <template v-else>
          <span class="text-muted text-xs">{{ scopeLabel(row.original) }}</span>
          <NuxtLink
            v-if="row.original.reasons.some(r => r.includes('configured'))"
            :to="`/applications/${row.original.applicationId}`"
            class="text-xs text-primary underline ml-1"
          >configure</NuxtLink>
        </template>
      </template>
      <template #latestRun-cell="{ row }">
        <UBadge
          v-if="row.original.latestRun"
          :color="(stateColors[row.original.latestRun.state] as any) || 'neutral'"
          variant="subtle"
        >
          {{ assessmentLabel(row.original.latestRun.assessment) }} (rev {{ row.original.latestRun.revision }})
        </UBadge>
        <span
          v-else
          class="text-muted"
        >—</span>
      </template>
      <template #gpaStatus-cell="{ row }">
        {{ row.original.gpaStatus || '—' }}
      </template>
    </UTable>

    <div class="flex items-center justify-between text-sm text-muted">
      <template v-if="activeTab === 'queue'">
        <span>{{ data?.total || 0 }} runs</span>
        <UPagination
          v-model:page="page"
          :total="data?.total || 0"
          :items-per-page="limit"
        />
      </template>
      <template v-else>
        <span>{{ candidates?.total || 0 }} submissions — {{ candidates?.eligible || 0 }} eligible</span>
        <UButton
          v-if="eligibleRecords.length"
          :label="allEligibleSelected ? 'Deselect all eligible' : 'Select all eligible'"
          variant="ghost"
          size="xs"
          @click="toggleAllEligible"
        />
      </template>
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
            <div><span class="text-muted">Advisory assessment:</span> {{ assessmentLabel(detail.run.assessment?.outcome) }} ({{ detail.run.state }})</div>
            <div><span class="text-muted">Machine core GPA:</span> {{ displayGpa(detail.comparison?.machineGpa) }}</div>
            <div><span class="text-muted">Human GPA Recording:</span> {{ displayGpa(detail.comparison?.humanGpa) }}</div>
            <div><span class="text-muted">Machine − human:</span> {{ displayGpa(detail.comparison?.difference) }} (absolute {{ displayGpa(detail.comparison?.absoluteDifference) }})</div>
            <div><span class="text-muted">Human review:</span> {{ detail.comparison?.reviewId || '—' }} · {{ detail.comparison?.completedAt || 'No completion date' }}</div>
            <div><span class="text-muted">Extracted:</span> {{ detail.run.extraction?.completedAt || '—' }}</div>
            <div v-if="detail.comparison?.unavailableReason">
              {{ detail.comparison.unavailableReason }}
            </div>
            <div><span class="text-muted">Document coverage:</span> {{ detail.run.assessment?.coverageYears ?? '—' }} / {{ detail.run.assessment?.requiredCoverageYears ?? '—' }} years</div>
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
              · {{ result.complete ? 'coverage threshold met' : 'coverage threshold not met' }} (advisory; see calculation caveats below)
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
              <span><code class="text-xs">{{ item.code }}</code> — {{ item.message }}{{ item.fileId ? ` (file ${item.fileId})` : '' }}</span>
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
              Counted course rows ({{ detail.run.courses?.filter(c => c.includeTotal).length || 0 }})
            </h3>
            <table class="w-full text-xs border-collapse">
              <thead>
                <tr class="text-left text-muted">
                  <th class="p-1">
                    Course
                  </th><th class="p-1">
                    Year
                  </th><th class="p-1">
                    Lvl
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
                    Core
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(c, i) in detail.run.courses?.filter(c => c.includeTotal)"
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
                    {{ c.gradeLevel ?? '—' }}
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
                    {{ typeof c.weight === 'number' ? c.weight.toFixed(2) : '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.classification || '—' }}
                  </td>
                  <td class="p-1">
                    {{ c.includeCore ? 'Yes' : 'No' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section>
            <h3 class="font-semibold mb-2">
              All extracted course rows ({{ detail.run.courses?.length || 0 }})
            </h3>
            <table class="w-full text-xs border-collapse">
              <thead>
                <tr class="text-left text-muted">
                  <th class="p-1">
                    Course
                  </th><th class="p-1">
                    Year
                  </th><th class="p-1">
                    Lvl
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
                    {{ c.gradeLevel ?? '—' }}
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
                    {{ typeof c.weight === 'number' ? c.weight.toFixed(2) : '—' }}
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

          <section
            v-if="detail.revisions?.length"
            class="space-y-2"
          >
            <h3 class="font-semibold">
              Revision history and notes
            </h3>
            <div
              v-for="revision in detail.revisions"
              :key="String(revision._id)"
              class="text-sm border rounded p-2"
            >
              Revision {{ revision.revision }} · {{ revision.state }} · {{ revision.createdAt }}
              <div
                v-for="(note, i) in revision.decisions"
                :key="i"
              >
                {{ note.at }} · {{ note.actor }} · {{ note.action }}: {{ note.rationale }}
              </div>
            </div>
          </section>
          <section class="space-y-3 border-t pt-4">
            <UTextarea
              v-model="rationale"
              placeholder="Advisory note (required to save; optional for retry)"
              :rows="2"
            />
            <div class="flex gap-2">
              <UButton
                label="Save note"
                :loading="decisionPending"
                :disabled="!rationale.trim() || detail.run.state === 'stale'"
                @click="decide('note')"
              />
              <UButton
                label="Retry extraction"
                variant="soft"
                :disabled="detail.run.state === 'stale'"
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
