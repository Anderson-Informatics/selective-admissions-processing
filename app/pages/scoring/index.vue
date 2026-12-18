<script setup lang="ts">
import type { SelectItem, TableColumn } from '@nuxt/ui'
import type { DecisionResult } from '../../../server/utils/decisionScoring'
import type { DecisionWorkflowStatus, ScoreRecord } from '../../../server/models/ScoreRecord'

interface Cycle { _id: string, year: string, name: string, active: boolean }
interface Application { _id: string, name: string, scoring?: { enabled?: boolean } }
interface PreviewRecord {
  submissionId: string
  submissionIdInt?: number
  applicantName: string
  currentStageId?: string
  currentStageName?: string
  hsptTaken: boolean
  gpaRecorded: boolean
  essayScored: boolean
  gpa?: { raw?: number | null, source?: string | null, multiplier?: number, bonus?: number, score?: number }
  exam?: { reading?: number, math?: number, language?: number, science?: number, overall?: number }
  essay?: { score?: number | null, reviewCount?: number }
  dpscdBonus: number
  marygroveBonus: number
  marygroveCatchment?: string
  totalAppScore: number | null
  totalMarygroveScore: number | null
  inputsComplete: boolean
  missingInputs: string[]
  decision?: DecisionResult | null
  decisionStatus?: DecisionWorkflowStatus | null
  routingEvaluation?: ScoreRecord['routingEvaluation']
  configFingerprint?: string | null
  compiledAt?: string
  percentiles: Record<string, number | null>
}
interface PreviewResult {
  applicationId: string
  applicationName: string
  placementPathway?: string | null
  supportingComponents: string[]
  summary: { submissions: number, compiled: number, ready: number, missingExam: number, missingGpa: number, missingEssay: number }
  records: PreviewRecord[]
}
interface Job { _id: string, status: string }

const toast = useToast()
const { data: cycles } = await useFetch<Cycle[]>('/api/cycles')
const selectedCycleId = ref('')
const selectedApplicationId = ref('')
const previewLoading = ref(false)
const savedLoading = ref(false)
const downloading = ref(false)
const savedResult = ref<PreviewResult | null>(null)
const previewResult = ref<PreviewResult | null>(null)
const viewMode = ref<'saved' | 'preview'>('saved')
const result = computed(() => viewMode.value === 'preview' ? previewResult.value : savedResult.value)
const confirmJobOpen = ref(false)
const queueingJob = ref(false)
const skipInternalFormSync = ref(false)
const createdJob = ref<Job | null>(null)
const search = ref('')
const decisionMode = computed(() => result.value?.placementPathway === 'decision')
const hasComponent = (component: string) => Boolean(result.value?.supportingComponents?.includes(component))
type SummaryFilter = 'all' | 'ready' | 'missingExam' | 'missingGpa' | 'missingEssay' | 'proposed' | 'waitlisted' | 'attention' | 'decisionComplete'
const summaryFilter = ref<SummaryFilter>('all')

function toggleFilter(filter: SummaryFilter) {
  summaryFilter.value = summaryFilter.value === filter ? 'all' : filter
}

const summaryCards = computed<{ key: SummaryFilter, label: string, value: number }[]>(() => {
  const summary = result.value?.summary
  return [
    { key: 'all', label: 'Compiled', value: summary?.compiled ?? 0 },
    { key: 'ready', label: 'Inputs complete', value: summary?.ready ?? 0 },
    ...(decisionMode.value
      ? [
          { key: 'decisionComplete' as const, label: 'Decision complete', value: result.value?.records.filter(record => record.decisionStatus?.status === 'complete').length || 0 },
          { key: 'proposed' as const, label: 'Proposed', value: result.value?.records.filter(record => record.decision?.proposed).length || 0 },
          { key: 'waitlisted' as const, label: 'Waitlisted', value: result.value?.records.filter(record => record.decision?.waitlists?.length).length || 0 },
          { key: 'attention' as const, label: 'Needs attention', value: result.value?.records.filter(record => record.decision?.needsAttention).length || 0 }
        ]
      : []),
    { key: 'missingExam', label: 'Missing exam', value: summary?.missingExam ?? 0 },
    { key: 'missingGpa', label: 'Missing GPA', value: summary?.missingGpa ?? 0 },
    { key: 'missingEssay', label: 'Missing essay', value: summary?.missingEssay ?? 0 }
  ]
})

watchEffect(() => {
  const active = cycles.value?.find(cycle => cycle.active)
  if (active && !selectedCycleId.value) selectedCycleId.value = active._id
})

const requestFetch = useRequestFetch()
const { data: applications } = useAsyncData<Application[]>(
  'scoring-applications',
  () => selectedCycleId.value
    ? requestFetch<Application[]>(`/api/applications?cycleId=${selectedCycleId.value}`)
    : Promise.resolve([]),
  { default: () => [], watch: [selectedCycleId] }
)

const cycleItems = computed<SelectItem[]>(() => (cycles.value || []).map(cycle => ({ label: `${cycle.year} — ${cycle.name}`, value: cycle._id })))
const applicationItems = computed<SelectItem[]>(() => (applications.value || []).map(application => ({
  label: application.scoring?.enabled === false ? `${application.name} (scoring off)` : application.name,
  value: application._id
})))

watch(applications, (list) => {
  if (list?.length && !list.some(app => app._id === selectedApplicationId.value)) {
    selectedApplicationId.value = list.find(app => app.scoring?.enabled !== false)?._id || list[0]!._id
  }
}, { immediate: true })

let savedRequestId = 0
async function loadSaved() {
  const id = ++savedRequestId
  if (!selectedCycleId.value || !selectedApplicationId.value) {
    savedResult.value = null
    return
  }
  savedLoading.value = true
  try {
    const data = await $fetch<PreviewResult>('/api/scores', {
      query: { cycleId: selectedCycleId.value, applicationId: selectedApplicationId.value }
    })
    if (id === savedRequestId) savedResult.value = data
  } catch (error: unknown) {
    if (id === savedRequestId) {
      savedResult.value = null
      toast.add({ title: (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not load saved scoring results', color: 'error' })
    }
  } finally {
    if (id === savedRequestId) savedLoading.value = false
  }
}

watch(selectedCycleId, () => {
  selectedApplicationId.value = ''
  savedResult.value = null
  previewResult.value = null
  viewMode.value = 'saved'
})

watch(selectedApplicationId, () => {
  previewResult.value = null
  createdJob.value = null
  viewMode.value = 'saved'
  summaryFilter.value = 'all'
  loadSaved()
}, { immediate: true })

const filteredRecords = computed(() => {
  const query = search.value.trim().toLowerCase()
  let records = result.value?.records || []
  switch (summaryFilter.value) {
    case 'decisionComplete':
      records = records.filter(record => record.decisionStatus?.status === 'complete')
      break
    case 'proposed':
      records = records.filter(record => record.decision?.proposed)
      break
    case 'waitlisted':
      records = records.filter(record => record.decision?.waitlists?.length)
      break
    case 'attention':
      records = records.filter(record => record.decision?.needsAttention)
      break
    case 'ready':
      records = records.filter(record => record.inputsComplete)
      break
    case 'missingExam':
      records = records.filter(record => record.missingInputs?.includes('exam'))
      break
    case 'missingGpa':
      records = records.filter(record => record.missingInputs?.includes('gpa'))
      break
    case 'missingEssay':
      records = records.filter(record => record.missingInputs?.includes('essay'))
      break
  }
  if (!query) return records
  return records.filter(record =>
    record.applicantName.toLowerCase().includes(query)
    || record.submissionId.toLowerCase().includes(query)
    || String(record.submissionIdInt ?? '').includes(query)
  )
})

const flagColor = (ok: boolean) => ok ? 'success' : 'error'

const UButton = resolveComponent('UButton')
const sorting = ref([{ id: 'totalAppScore', desc: true }])

function sortableColumn(
  id: string,
  label: string,
  accessorFn: (record: PreviewRecord) => string | number | undefined,
  numeric = true
): TableColumn<PreviewRecord> {
  return {
    id,
    accessorFn,
    enableSorting: true,
    header: ({ column }) => {
      const sorted = column.getIsSorted()
      return h(UButton, {
        color: 'neutral',
        variant: 'ghost',
        label,
        icon: sorted ? (sorted === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow') : 'i-lucide-arrow-up-down',
        class: '-mx-2.5',
        onClick: () => column.toggleSorting(sorted === 'asc')
      })
    },
    sortUndefined: 'last',
    sortingFn: numeric ? 'basic' : 'alphanumeric'
  }
}

watch(decisionMode, (enabled) => {
  sorting.value = enabled ? [{ id: 'applicantName', desc: false }] : [{ id: 'totalAppScore', desc: true }]
  summaryFilter.value = 'all'
})
const columns = computed<TableColumn<PreviewRecord>[]>(() => {
  const componentColumns: TableColumn<PreviewRecord>[] = []
  if (hasComponent('gpa')) componentColumns.push(sortableColumn('gpaScore', 'GPA Score', record => record.gpa?.score ?? undefined))
  if (hasComponent('exam')) componentColumns.push(sortableColumn('examScore', 'Exam', record => record.exam?.overall ?? undefined))
  if (hasComponent('essay')) componentColumns.push(sortableColumn('essayScore', 'Essay', record => record.essay?.score ?? undefined))
  if (hasComponent('dpscdBonus')) componentColumns.push(sortableColumn('dpscdBonus', 'DPSCD', record => record.dpscdBonus))
  if (hasComponent('marygroveBonus')) componentColumns.push(sortableColumn('marygroveBonus', 'MG', record => record.marygroveBonus))
  return [
    sortableColumn('applicantName', 'Applicant', record => record.applicantName, false),
    sortableColumn('flags', 'Inputs', record => -(record.missingInputs?.length || 0)),
    ...componentColumns,
    ...(decisionMode.value
      ? [
          sortableColumn('decisionStatus', 'Decision status', record => record.decisionStatus?.status, false),
          sortableColumn('proposed', 'Proposed choice', record => record.decision?.proposed?.rank),
          { id: 'decision', header: 'School decisions / proposed placement' }
        ]
      : [
          sortableColumn('totalAppScore', 'Total App', record => record.totalAppScore ?? undefined),
          sortableColumn('totalMarygroveScore', 'Total MG', record => record.totalMarygroveScore ?? undefined),
          sortableColumn('percentileTotal', 'Pctl', record => record.percentiles?.total ?? undefined)
        ])
  ]
})

async function runPreview() {
  if (!selectedCycleId.value || !selectedApplicationId.value) return
  previewLoading.value = true
  previewResult.value = null
  try {
    previewResult.value = await $fetch<PreviewResult>('/api/scores/preview', {
      method: 'POST',
      body: { cycleId: selectedCycleId.value, applicationId: selectedApplicationId.value }
    })
    viewMode.value = 'preview'
  } catch (error: unknown) {
    const message = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Preview failed'
    toast.add({ title: message, color: 'error' })
  } finally {
    previewLoading.value = false
  }
}

async function queueScoreJob() {
  if (!selectedCycleId.value || !selectedApplicationId.value) return
  queueingJob.value = true
  try {
    createdJob.value = await $fetch<Job>('/api/jobs', {
      method: 'POST',
      body: {
        type: 'score_compilation',
        cycleId: selectedCycleId.value,
        payload: { applicationId: selectedApplicationId.value, skipInternalFormSync: skipInternalFormSync.value }
      }
    })
    confirmJobOpen.value = false
    toast.add({ title: 'Score compilation queued', color: 'success' })
  } catch (error: unknown) {
    toast.add({ title: (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not queue score compilation', color: 'error' })
  } finally {
    queueingJob.value = false
  }
}

async function downloadScores() {
  if (!selectedCycleId.value || !selectedApplicationId.value || !savedResult.value?.records.length) return
  downloading.value = true
  try {
    const response = await $fetch.raw<Blob>('/api/scores/export', {
      query: { cycleId: selectedCycleId.value, applicationId: selectedApplicationId.value },
      responseType: 'blob'
    })
    if (!response._data) return
    const url = URL.createObjectURL(response._data)
    const link = document.createElement('a')
    link.href = url
    link.download = `scores-${selectedApplicationId.value}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast.add({ title: 'Scores downloaded', color: 'success' })
  } catch (error: unknown) {
    const data = (error as { data?: Blob | { statusMessage?: string } }).data
    let message = 'Score download failed.'
    if (data instanceof Blob) {
      try {
        message = JSON.parse(await data.text()).statusMessage || message
      } catch {
        message = 'Score download failed.'
      }
    } else message = data?.statusMessage || message
    toast.add({ title: message, color: 'error' })
  } finally {
    downloading.value = false
  }
}

function formatNumber(value: unknown): string {
  return value == null ? '—' : (typeof value === 'number' ? (Number.isInteger(value) ? String(value) : value.toFixed(2)) : String(value))
}

const decisionStatusLabels: Record<DecisionWorkflowStatus['status'], string> = {
  inputs_incomplete: 'Inputs incomplete',
  awaiting_stage: 'Not in School Decision',
  awaiting_assignment: 'Awaiting assignments',
  awaiting_reviews: 'Awaiting reviews',
  complete: 'Complete',
  configuration_incomplete: 'Configuration incomplete'
}
function decisionStatusColor(status?: DecisionWorkflowStatus['status']) {
  if (status === 'complete') return 'success'
  if (status === 'awaiting_reviews' || status === 'awaiting_assignment') return 'warning'
  return 'error'
}
</script>

<template>
  <UContainer class="py-8">
    <PageHeader
      title="Scoring"
      help="scoring"
      class="mb-6"
    >
      <p class="text-muted">
        Saved score compilations load by default. Preview evaluates live data without writing; running the scoring job persists new results.
      </p>
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3 mb-6">
      <UFormField
        label="Cycle"
        class="w-64"
      >
        <USelect
          v-model="selectedCycleId"
          :items="cycleItems"
          value-key="value"
          placeholder="Select a cycle"
          class="w-full"
        />
      </UFormField>
      <UFormField
        label="Application"
        class="w-72"
      >
        <USelect
          v-model="selectedApplicationId"
          :items="applicationItems"
          value-key="value"
          placeholder="Select an application"
          class="w-full"
        />
      </UFormField>
      <UButton
        label="Run preview"
        icon="i-lucide-play"
        :loading="previewLoading"
        :disabled="!selectedCycleId || !selectedApplicationId"
        @click="runPreview"
      />
      <UButton
        label="Download Excel"
        icon="i-lucide-download"
        color="neutral"
        variant="outline"
        :loading="downloading"
        :disabled="!savedResult?.records.length"
        @click="downloadScores"
      />
      <UButton
        label="Refresh saved results"
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        :loading="savedLoading"
        :disabled="!selectedCycleId || !selectedApplicationId"
        @click="loadSaved"
      />
    </div>

    <div class="flex flex-wrap items-center gap-2 mb-4">
      <UBadge
        :label="viewMode === 'preview' ? 'Preview — not saved' : 'Saved compilation'"
        :color="viewMode === 'preview' ? 'warning' : 'success'"
        variant="subtle"
      />
      <UButton
        v-if="viewMode === 'preview'"
        label="Back to saved results"
        size="sm"
        color="neutral"
        variant="ghost"
        @click="viewMode = 'saved'"
      />
      <UButton
        v-if="viewMode === 'preview' && result"
        label="Run scoring job"
        icon="i-lucide-database-zap"
        color="warning"
        @click="confirmJobOpen = true"
      />
      <template v-if="createdJob">
        <UBadge
          :label="`Job ${createdJob.status}`"
          color="info"
          variant="subtle"
        />
        <NuxtLink
          to="/jobs"
          class="text-sm text-primary underline"
        >View jobs</NuxtLink>
      </template>
    </div>

    <template v-if="result?.records.length">
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-5 mb-6">
        <UCard
          v-for="card in summaryCards"
          :key="card.key"
          class="cursor-pointer transition-colors"
          :class="summaryFilter === card.key ? 'ring-2 ring-primary' : 'hover:bg-elevated'"
          @click="toggleFilter(card.key)"
        >
          <div class="text-2xl font-semibold">
            {{ card.value }}
          </div>
          <div class="text-sm text-muted">
            {{ card.label }}
          </div>
        </UCard>
      </div>

      <div class="flex items-center justify-between gap-3 mb-3">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Search applicant…"
          class="w-72"
        />
        <span class="text-sm text-muted">{{ filteredRecords.length }} / {{ result.records.length }} rows</span>
      </div>

      <HorizontalScroll>
        <UTable
          v-model:sorting="sorting"
          :data="filteredRecords"
          :columns="columns"
          class="border rounded-lg"
        >
          <template #decision-cell="{ row }">
            <ScoringDecisionScoreDetail
              v-if="row.original.decision"
              :decision="row.original.decision"
              :status="row.original.decisionStatus"
              :fingerprint="row.original.configFingerprint"
              :compiled-at="row.original.compiledAt"
            />
          </template>
          <template #decisionStatus-cell="{ row }">
            <UBadge
              :label="row.original.decisionStatus ? decisionStatusLabels[row.original.decisionStatus.status] : 'Not compiled with status'"
              :color="row.original.decisionStatus ? decisionStatusColor(row.original.decisionStatus.status) : 'neutral'"
              variant="subtle"
            />
          </template>
          <template #flags-cell="{ row }">
            <div class="flex gap-1">
              <UBadge
                v-if="hasComponent('exam')"
                label="HSPT"
                size="sm"
                :color="flagColor(row.original.hsptTaken)"
                variant="subtle"
              />
              <UBadge
                v-if="hasComponent('gpa')"
                label="GPA"
                size="sm"
                :color="flagColor(row.original.gpaRecorded)"
                variant="subtle"
              />
              <UBadge
                v-if="hasComponent('essay')"
                label="Essay"
                size="sm"
                :color="flagColor(row.original.essayScored)"
                variant="subtle"
              />
            </div>
          </template>
          <template #gpaScore-cell="{ row }">
            {{ formatNumber(row.original.gpa?.score) }}
            <span
              v-if="row.original.gpa?.raw != null"
              class="text-xs text-muted"
            >({{ row.original.gpa.raw }} · ×{{ row.original.gpa.multiplier }}{{ row.original.gpa.bonus ? ` +${row.original.gpa.bonus}` : '' }})</span>
          </template>
          <template #examScore-cell="{ row }">
            {{ formatNumber(row.original.exam?.overall) }}
          </template>
          <template #essayScore-cell="{ row }">
            {{ formatNumber(row.original.essay?.score) }}
          </template>
          <template #percentileTotal-cell="{ row }">
            {{ formatNumber(row.original.percentiles?.total) }}
          </template>
        </UTable>
      </HorizontalScroll>
    </template>
    <UAlert
      v-else-if="!savedLoading && !previewLoading"
      color="info"
      variant="subtle"
      title="No saved scoring data"
      description="Select an application and run a preview, or run score compilation to create saved results."
    />

    <UModal
      v-model:open="confirmJobOpen"
      title="Run score compilation?"
    >
      <template #body>
        <div class="space-y-3 text-sm">
          <p>
            This queues a live score compilation for {{ result?.applicationName }}. It writes ScoreRecord data in the database.
          </p>
          <UAlert
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            title="Potential Submittable writes"
            description="If an internal form is configured and enabled, the job can write scoring fields back to Submittable."
          />
          <UCheckbox
            v-model="skipInternalFormSync"
            label="Skip internal form write-back for this run"
          />
        </div>
      </template>
      <template #footer="{ close }">
        <div class="flex justify-end gap-2">
          <UButton
            label="Cancel"
            color="neutral"
            variant="outline"
            @click="close"
          />
          <UButton
            label="Queue scoring job"
            color="warning"
            :loading="queueingJob"
            @click="queueScoreJob"
          />
        </div>
      </template>
    </UModal>
  </UContainer>
</template>
