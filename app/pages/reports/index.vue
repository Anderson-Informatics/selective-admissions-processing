<script setup lang="ts">
import type { SelectItem, TableColumn } from '@nuxt/ui'

interface Cycle { _id: string, name: string, year: string, active: boolean }
interface ReportSummary { key: string, name: string, description: string }
interface ApplicationReports { applicationId: string, applicationName: string, reports: ReportSummary[] }
interface ReportData {
  key: string
  name: string
  description: string
  columns: { key: string, header: string }[]
  rows: Record<string, unknown>[]
}

const toast = useToast()
const { data: cycles } = await useFetch<Cycle[]>('/api/cycles')
const selectedCycleId = ref('')
watchEffect(() => {
  if (!selectedCycleId.value) selectedCycleId.value = cycles.value?.find(cycle => cycle.active)?._id || ''
})
const cycleItems = computed(() => (cycles.value || []).map(cycle => ({ label: `${cycle.year} — ${cycle.name}`, value: cycle._id })))

const requestFetch = useRequestFetch()
const { data: applications } = useAsyncData<ApplicationReports[]>(
  'reports-applications',
  () => {
    if (!selectedCycleId.value) return Promise.resolve([])
    return requestFetch<ApplicationReports[]>('/api/reports', { query: { cycleId: selectedCycleId.value } })
  },
  { default: () => [], watch: [selectedCycleId] }
)

const reportItems = computed<SelectItem[]>(() => (applications.value || []).flatMap(application =>
  application.reports.map(report => ({ label: `${application.applicationName} — ${report.name}`, value: `${application.applicationId}:${report.key}` }))
))
const selectedReport = ref('')
watch(applications, () => {
  if (!reportItems.value.some(item => (item as { value: string }).value === selectedReport.value)) {
    selectedReport.value = reportItems.value[0] ? String((reportItems.value[0] as { value: string }).value) : ''
  }
}, { immediate: true })

const report = ref<ReportData | null>(null)
const loading = ref(false)
const errorMessage = ref('')
const search = ref('')
let requestId = 0
const selectedApplication = computed(() => {
  const applicationId = selectedReport.value.split(':')[0]
  return (applications.value || []).find(entry => entry.applicationId === applicationId)
})

async function loadReport() {
  const id = ++requestId
  report.value = null
  errorMessage.value = ''
  const [applicationId, key] = selectedReport.value.split(':')
  if (!selectedCycleId.value || !applicationId || !key) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await requestFetch<ReportData>(`/api/reports/${key}`, {
      query: { cycleId: selectedCycleId.value, applicationId }
    })
    if (id === requestId) report.value = result
  } catch (error: unknown) {
    if (id === requestId) errorMessage.value = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not load this report.'
  } finally {
    if (id === requestId) loading.value = false
  }
}
watch(selectedReport, () => {
  search.value = ''
  loadReport()
}, { immediate: true })

const tableColumns = computed<TableColumn<Record<string, unknown>>[]>(() =>
  (report.value?.columns || []).map(column => ({ accessorKey: column.key, header: column.header }))
)
const filteredRows = computed(() => {
  const needle = search.value.trim().toLowerCase()
  const rows = report.value?.rows || []
  if (!needle) return rows
  return rows.filter(row => Object.values(row).some(value => String(value ?? '').toLowerCase().includes(needle)))
})

const downloading = ref(false)
async function download() {
  const [applicationId, key] = selectedReport.value.split(':')
  if (!selectedCycleId.value || !applicationId || !key) return
  downloading.value = true
  try {
    const response = await $fetch.raw<Blob>(`/api/reports/${key}/export`, {
      query: { cycleId: selectedCycleId.value, applicationId },
      responseType: 'blob'
    })
    if (!response._data) return
    const url = URL.createObjectURL(response._data)
    const link = document.createElement('a')
    link.href = url
    const filename = response.headers.get('Content-Disposition')?.split('filename*=UTF-8\'\'')[1]
    link.download = filename ? decodeURIComponent(filename) : `${key}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast.add({ title: 'Report downloaded', color: 'success' })
  } catch (error: unknown) {
    const data = (error as { data?: Blob | { statusMessage?: string } }).data
    let message = 'Report download failed.'
    if (data instanceof Blob) {
      try {
        message = JSON.parse(await data.text()).statusMessage || message
      } catch {
        message = 'Report download failed.'
      }
    } else message = data?.statusMessage || message
    toast.add({ title: message, color: 'error' })
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <UContainer class="space-y-6 py-8">
    <PageHeader
      title="Reports &amp; Exports"
      help="reports"
    >
      <template #actions>
        <USelect
          v-model="selectedCycleId"
          :items="cycleItems"
          class="w-64"
        />
        <USelect
          v-model="selectedReport"
          :items="reportItems"
          class="w-96"
          placeholder="Select a report"
        />
        <UButton
          icon="i-lucide-download"
          :loading="downloading"
          :disabled="!report || loading"
          @click="download"
        >
          Download Excel
        </UButton>
      </template>
    </PageHeader>

    <UAlert
      v-if="!reportItems.length"
      color="info"
      variant="subtle"
      title="No reports are configured for applications in this cycle."
    />
    <UAlert
      v-if="errorMessage"
      color="error"
      variant="subtle"
      :title="errorMessage"
    />

    <template v-if="report">
      <div class="flex items-center justify-between gap-4">
        <div>
          <h2 class="text-lg font-semibold">
            {{ selectedApplication?.applicationName }} — {{ report.name }}
          </h2>
          <p class="text-sm text-muted">
            {{ report.description }}
          </p>
        </div>
        <UInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Search report"
          class="w-64"
        />
      </div>
      <HorizontalScroll>
        <UTable
          :data="filteredRows"
          :columns="tableColumns"
          :loading="loading"
        >
          <template #link-cell="{ row }">
            <ULink
              :href="row.original.link as string"
              target="_blank"
              class="text-primary underline"
            >Open</ULink>
          </template>
        </UTable>
      </HorizontalScroll>
    </template>
  </UContainer>
</template>
