<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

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
  () => selectedCycleId.value
    ? requestFetch<ApplicationReports[]>('/api/reports', { query: { cycleId: selectedCycleId.value } })
    : Promise.resolve([]),
  { default: () => [], watch: [selectedCycleId] }
)

const selectedApplicationId = ref('')
const selectedReportKey = ref('')
const selectedApplication = computed(() => (applications.value || []).find(application => application.applicationId === selectedApplicationId.value))

watch(applications, (list) => {
  if (!list?.some(application => application.applicationId === selectedApplicationId.value)) {
    selectedApplicationId.value = list?.[0]?.applicationId || ''
  }
}, { immediate: true })

watch(selectedApplicationId, () => {
  const reports = selectedApplication.value?.reports || []
  if (!reports.some(report => report.key === selectedReportKey.value)) selectedReportKey.value = reports[0]?.key || ''
}, { immediate: true })

const report = ref<ReportData | null>(null)
const loading = ref(false)
const errorMessage = ref('')
const search = ref('')
let requestId = 0

async function loadReport() {
  const id = ++requestId
  report.value = null
  errorMessage.value = ''
  if (!selectedCycleId.value || !selectedApplicationId.value || !selectedReportKey.value) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await requestFetch<ReportData>(`/api/reports/${selectedReportKey.value}`, {
      query: { cycleId: selectedCycleId.value, applicationId: selectedApplicationId.value }
    })
    if (id === requestId) report.value = result
  } catch (error: unknown) {
    if (id === requestId) errorMessage.value = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not load this report.'
  } finally {
    if (id === requestId) loading.value = false
  }
}
watch([selectedApplicationId, selectedReportKey], () => {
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
  if (!selectedCycleId.value || !selectedApplicationId.value || !selectedReportKey.value) return
  downloading.value = true
  try {
    const response = await $fetch.raw<Blob>(`/api/reports/${selectedReportKey.value}/export`, {
      query: { cycleId: selectedCycleId.value, applicationId: selectedApplicationId.value },
      responseType: 'blob'
    })
    if (!response._data) return
    const url = URL.createObjectURL(response._data)
    const link = document.createElement('a')
    link.href = url
    const filename = response.headers.get('Content-Disposition')?.split('filename*=UTF-8\'\'')[1]
    link.download = filename ? decodeURIComponent(filename) : `${selectedReportKey.value}.xlsx`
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
        <UFormField label="Cycle">
          <USelect
            v-model="selectedCycleId"
            :items="cycleItems"
            class="w-64"
          />
        </UFormField>
      </template>
    </PageHeader>

    <UAlert
      v-if="!applications?.length"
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

    <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <section class="space-y-4 min-w-0">
        <template v-if="report">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 class="text-lg font-semibold">
                {{ selectedApplication?.applicationName }} — {{ report.name }}
              </h2>
              <p class="text-sm text-muted">
                {{ report.description }}
              </p>
            </div>
            <div class="flex items-center gap-2">
              <UInput
                v-model="search"
                icon="i-lucide-search"
                placeholder="Search report"
                class="w-64"
              />
              <UButton
                icon="i-lucide-download"
                :loading="downloading"
                :disabled="loading"
                @click="download"
              >
                Download Excel
              </UButton>
            </div>
          </div>
          <p class="text-sm text-muted">
            {{ filteredRows.length }} / {{ report.rows.length }} rows
          </p>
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
        <UCard v-else-if="loading">
          <div class="text-sm text-muted">
            Loading report…
          </div>
        </UCard>
        <UCard v-else>
          <div class="text-sm text-muted">
            Select an application and report to view it here.
          </div>
        </UCard>
      </section>

      <aside class="space-y-4 lg:sticky lg:top-6 self-start">
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Applications
            </h2>
          </template>
          <div class="space-y-1">
            <UButton
              v-for="application in applications || []"
              :key="application.applicationId"
              :label="application.applicationName"
              :color="selectedApplicationId === application.applicationId ? 'primary' : 'neutral'"
              :variant="selectedApplicationId === application.applicationId ? 'soft' : 'ghost'"
              class="w-full justify-start"
              @click="selectedApplicationId = application.applicationId"
            />
          </div>
        </UCard>

        <UCard v-if="selectedApplication">
          <template #header>
            <h2 class="font-semibold">
              Reports
            </h2>
          </template>
          <div class="space-y-2">
            <button
              v-for="item in selectedApplication.reports"
              :key="item.key"
              type="button"
              class="w-full rounded-lg border p-3 text-left transition-colors"
              :class="selectedReportKey === item.key ? 'border-primary bg-primary/5' : 'border-default hover:bg-elevated'"
              @click="selectedReportKey = item.key"
            >
              <div class="font-medium">
                {{ item.name }}
              </div>
              <div class="text-sm text-muted">
                {{ item.description }}
              </div>
            </button>
          </div>
        </UCard>
      </aside>
    </div>
  </UContainer>
</template>
