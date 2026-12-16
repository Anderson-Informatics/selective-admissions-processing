<script setup lang="ts">
import type { SelectItem, TableColumn } from '@nuxt/ui'

interface Cycle { _id: string, year: string, name: string, active: boolean }

interface YearCheck {
  fileId: string
  fileName: string
  schoolYear: string
  gradesPresent: boolean
  nameMatch: boolean
  schoolPresent: boolean
  annualGradesAvailable: number
  coverage: number
  targetCoverage: number
}

interface YearSummary {
  schoolYear: string
  fileNames: string[]
  gradesPresent: boolean
  nameMatch: boolean
  schoolPresent: boolean
  annualGradesAvailable: number
  coverage: number
  targetCoverage: number
}

interface Completion {
  studentName?: string
  filesProcessed: number
  totalYearsAvailable: number
  requiredTotalYears: number
  totalAnnualGradesAvailable: number
  estimatedStatus: 'ready_for_calculation' | 'incomplete' | 'document_errors'
  missingSchoolYears: string[]
  partialSchoolYears: string[]
  reasons: string[]
  yearChecks: YearCheck[]
  yearSummaries: YearSummary[]
}

interface RunRow {
  _id: string
  submissionId: string
  submissionIdInt?: number
  state: string
  revision: number
  completion?: Completion
  extraction?: { studentName?: string, schoolName?: string }
  issues?: { code: string, severity: string }[]
  updatedAt?: string
}

interface RunDoc extends Omit<RunRow, 'issues' | 'extraction'> {
  extraction?: Record<string, unknown>
  issues?: { code: string, severity: string, message?: string, fileId?: string }[]
  files?: { entryId: string, fileId: string, fileName: string, fileSizeBytes?: number }[]
  decisions?: { action: string, actor: string, rationale?: string, at: string }[]
}

interface RunDetail {
  run: RunDoc
  submission?: { submissionIdInt?: number, mappedFields?: Record<string, string> }
  revisions?: { _id: string, revision: number, state: string, completion?: { estimatedStatus?: string }, createdAt: string, decisions: { at: string, actor: string, action: string, rationale?: string }[] }[]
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

const statusItems: SelectItem[] = [
  { label: 'Document errors', value: 'document_errors' },
  { label: 'Incomplete', value: 'incomplete' },
  { label: 'Ready for calculation', value: 'ready_for_calculation' },
  { label: 'All statuses', value: 'all' }
]
const selectedStatus = ref('document_errors')
const searchInput = ref('')
const search = ref('')
const page = ref(1)
const limit = 50

watch([selectedCycleId, selectedStatus, search], () => {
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
      status: selectedStatus.value === 'all' ? '' : selectedStatus.value,
      search: search.value,
      page: page.value,
      limit
    }
  })
}, { watch: [selectedCycleId, selectedStatus, search, page] })

const exportUrl = computed(() => selectedCycleId.value
  ? `/api/gpa/documents/export?cycleId=${encodeURIComponent(selectedCycleId.value)}`
  : '')
const processedCount = computed(() => Object.values(data.value?.counts || {}).reduce((sum, count) => sum + count, 0))

const statusColors: Record<string, string> = {
  ready_for_calculation: 'success', incomplete: 'warning', document_errors: 'error', stale: 'neutral', error: 'error', analyzed: 'info', processing: 'info'
}
const statusLabel = (value?: string) => ({ ready_for_calculation: 'Ready for Calculation', incomplete: 'Incomplete', document_errors: 'Document Errors' }[value || ''] || 'Legacy / not assessed')
const percent = (value?: number | null) => value == null ? '—' : `${value.toFixed(value % 1 ? 1 : 0)}%`
const years = (value?: string[]) => value?.length ? value.join(', ') : '—'

const columns: TableColumn<RunRow>[] = [
  { accessorKey: 'submissionIdInt', header: 'Sub ID' },
  { id: 'student', header: 'Student (document)' },
  { accessorKey: 'status', header: 'Estimated status' },
  { accessorKey: 'filesProcessed', header: 'Files' },
  { accessorKey: 'total', header: 'Total grades available' },
  { accessorKey: 'missing', header: 'Missing / partial years' },
  { accessorKey: 'issues', header: 'Issues' },
  { accessorKey: 'revision', header: 'Rev' },
  { accessorKey: 'updatedAt', header: 'Updated' }
]

function issueSummary(row: RunRow) {
  const issues = row.issues || []
  const blocking = issues.filter(i => i.severity === 'blocking').length
  const warnings = issues.filter(i => i.severity === 'warning').length
  if (!issues.length) return '—'
  return [blocking ? `${blocking} error` : '', warnings ? `${warnings} warning` : ''].filter(Boolean).join(', ')
}

function yearSummary(row: RunRow) {
  const completion = row.completion
  if (!completion) return '—'
  const missing = completion.missingSchoolYears.length ? `missing ${completion.missingSchoolYears.join(', ')}` : ''
  const partial = completion.partialSchoolYears.length ? `partial ${completion.partialSchoolYears.join(', ')}` : ''
  return [missing, partial].filter(Boolean).join('; ') || '—'
}

function displayedYearSummaries(completion?: Completion): YearSummary[] {
  if (completion?.yearSummaries?.length) return completion.yearSummaries
  const grouped = new Map<string, YearSummary>()
  for (const check of completion?.yearChecks || []) {
    const existing = grouped.get(check.schoolYear)
    if (!existing) {
      grouped.set(check.schoolYear, {
        schoolYear: check.schoolYear,
        fileNames: check.gradesPresent ? [check.fileName] : [],
        gradesPresent: check.gradesPresent,
        nameMatch: check.gradesPresent && check.nameMatch,
        schoolPresent: check.gradesPresent && check.schoolPresent,
        annualGradesAvailable: check.annualGradesAvailable,
        coverage: check.coverage,
        targetCoverage: check.targetCoverage
      })
      continue
    }
    if (check.gradesPresent && !existing.fileNames.includes(check.fileName)) existing.fileNames.push(check.fileName)
    existing.gradesPresent ||= check.gradesPresent
    existing.nameMatch = existing.gradesPresent && (existing.nameMatch || check.nameMatch)
    existing.schoolPresent = existing.gradesPresent && (existing.schoolPresent || check.schoolPresent)
    if (check.coverage > existing.coverage) {
      existing.coverage = check.coverage
      existing.annualGradesAvailable = check.annualGradesAvailable
    }
  }
  return [...grouped.values()]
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
  latestRun?: { state: string, estimatedStatus?: string, revision: number, filesProcessed?: number, totalAnnualGradesAvailable?: number, updatedAt?: string }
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
      title="Document completeness only"
      description="This queue estimates whether uploaded academic documents contain enough grade evidence for later GPA calculation. It never calculates GPA or changes official GPA records, status, scores, labels, routing, or internal forms."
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
          v-model="selectedStatus"
          :items="statusItems"
          class="w-56"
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
        <UButton
          label="Export XLSX"
          icon="i-lucide-download"
          color="neutral"
          variant="outline"
          :to="exportUrl"
          external
          download
          :disabled="!exportUrl || !processedCount"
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
        :color="(statusColors[state] as any) || 'neutral'"
        variant="subtle"
      >
        {{ statusLabel(String(state)) }}: {{ count }}
      </UBadge>
    </div>

    <UTable
      v-if="activeTab === 'queue'"
      :data="data?.records || []"
      :columns="columns"
      :loading="status === 'pending'"
      @select="(_e, row) => openDetail(row.original)"
    >
      <template #student-cell="{ row }">
        {{ row.original.completion?.studentName || row.original.extraction?.studentName || '—' }}
      </template>
      <template #status-cell="{ row }">
        <UBadge
          :color="(statusColors[row.original.completion?.estimatedStatus || ''] as any) || 'neutral'"
          variant="subtle"
        >
          {{ statusLabel(row.original.completion?.estimatedStatus) }}{{ row.original.state === 'stale' ? ' (stale)' : '' }}
        </UBadge>
      </template>
      <template #filesProcessed-cell="{ row }">
        {{ row.original.completion?.filesProcessed ?? '—' }}
      </template>
      <template #total-cell="{ row }">
        {{ percent(row.original.completion?.totalAnnualGradesAvailable) }}
      </template>
      <template #missing-cell="{ row }">
        {{ yearSummary(row.original) }}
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
          :color="(statusColors[row.original.latestRun.estimatedStatus || row.original.latestRun.state] as any) || 'neutral'"
          variant="subtle"
        >
          {{ statusLabel(row.original.latestRun.estimatedStatus) }} (rev {{ row.original.latestRun.revision }})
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
      :ui="{ content: 'w-full sm:max-w-4xl' }"
      title="GPA document completeness"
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
            <div><span class="text-muted">Student Name:</span> {{ detail.run.completion?.studentName || detail.run.extraction?.studentName || '—' }}</div>
            <div><span class="text-muted">Files Processed:</span> {{ detail.run.completion?.filesProcessed ?? '—' }}</div>
            <div><span class="text-muted">Estimated Completion Status:</span> {{ statusLabel(detail.run.completion?.estimatedStatus) }} ({{ detail.run.state }})</div>
            <div><span class="text-muted">Total Annual Grades Available:</span> {{ percent(detail.run.completion?.totalAnnualGradesAvailable) }}</div>
            <div><span class="text-muted">Total coverage:</span> {{ detail.run.completion?.totalYearsAvailable ?? '—' }} / {{ detail.run.completion?.requiredTotalYears ?? '—' }} school years</div>
            <div><span class="text-muted">Provider:</span> {{ detail.run.extraction?.provider }} {{ detail.run.extraction?.model }}</div>
            <div><span class="text-muted">Extracted:</span> {{ detail.run.extraction?.completedAt || '—' }}</div>
          </section>

          <UAlert
            v-if="detail.run.completion?.missingSchoolYears.length"
            title="Missing school-year evidence"
            :description="`No processed file contains grades for ${years(detail.run.completion.missingSchoolYears)}.`"
            color="warning"
            variant="subtle"
          />
          <UAlert
            v-if="detail.run.completion?.partialSchoolYears.length"
            title="Partial school-year evidence"
            :description="`Expected coverage is incomplete for ${years(detail.run.completion.partialSchoolYears)}.`"
            color="info"
            variant="subtle"
          />

          <section>
            <h3 class="font-semibold mb-2">
              School-year checks
            </h3>
            <table class="w-full text-xs border-collapse">
              <thead>
                <tr class="text-left text-muted">
                  <th class="p-1">
                    File Name
                  </th>
                  <th class="p-1">
                    School Year
                  </th>
                  <th class="p-1">
                    Grades Present
                  </th>
                  <th class="p-1">
                    Name Match
                  </th>
                  <th class="p-1">
                    School Present
                  </th>
                  <th class="p-1">
                    Annual Grades Available
                  </th>
                  <th class="p-1">
                    Expected coverage
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="check in displayedYearSummaries(detail.run.completion)"
                  :key="check.schoolYear"
                  class="border-t"
                >
                  <td class="p-1">
                    {{ check.fileNames.length ? check.fileNames.join(', ') : '—' }}
                  </td>
                  <td class="p-1">
                    {{ check.schoolYear }}
                  </td>
                  <td class="p-1">
                    {{ check.gradesPresent ? 'Yes' : 'No' }}
                  </td>
                  <td class="p-1">
                    {{ check.nameMatch ? 'Yes' : 'No' }}
                  </td>
                  <td class="p-1">
                    {{ check.schoolPresent ? 'Yes' : 'No' }}
                  </td>
                  <td class="p-1">
                    {{ percent(check.annualGradesAvailable) }}
                  </td>
                  <td class="p-1">
                    {{ percent((check.targetCoverage || 0) * 100) }}
                  </td>
                </tr>
              </tbody>
            </table>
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
              Revision {{ revision.revision }} · {{ statusLabel(revision.completion?.estimatedStatus || revision.state) }} · {{ revision.createdAt }}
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
