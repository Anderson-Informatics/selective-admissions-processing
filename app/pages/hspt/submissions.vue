<script setup lang="ts">
import { h, resolveComponent } from 'vue'
import type { SelectItem, TableColumn } from '@nuxt/ui'

interface Cycle {
  _id: string
  year: string
  name: string
  active: boolean
}

interface HsptSummary {
  _id: string
  firstName: string
  lastName: string
  birth: string
  overall: number
  resultId?: number
}

interface SubmissionRow {
  submissionId: string
  submissionIdInt?: number
  applicationId: string
  applicationName: string
  status: string
  fullName: string
  firstName: string
  lastName: string
  dob: string
  dpscdField: string
  studentNumber: string
  dpscd: boolean
  hsptResultId?: string
  hsptMatchType?: string
  hasSuggestedMatch: boolean
  hspt?: HsptSummary
}

interface UnlinkedResult {
  _id: string
  resultId?: number
  firstName: string
  lastName: string
  birth: string
  optCd: string
  testCenter: string
  batch: string
  overall: number
  score: number | null
  matchType: string | null
}

const toast = useToast()
const { data: cycles } = await useFetch<Cycle[]>('/api/cycles')
const selectedCycleId = ref('')

watchEffect(() => {
  const active = cycles.value?.find(c => c.active)
  if (active && !selectedCycleId.value) {
    selectedCycleId.value = active._id
  }
})

const linkedFilter = ref('all')
const dpscdFilter = ref('all')
const applicationFilter = ref('all')
const search = ref('')
const page = ref(1)
const limit = 25
const sorting = ref<{ id: string, desc: boolean }[]>([{ id: 'fullName', desc: false }])

const linkedItems: SelectItem[] = [
  { label: 'All', value: 'all' },
  { label: 'Linked', value: 'yes' },
  { label: 'Unlinked', value: 'no' }
]

const dpscdItems: SelectItem[] = [
  { label: 'All', value: 'all' },
  { label: 'DPSCD', value: 'yes' },
  { label: 'Non-DPSCD', value: 'no' }
]

const requestFetch = useRequestFetch()
const { data, status, refresh } = useAsyncData<{
  submissions: SubmissionRow[]
  total: number
  applications: { _id: string, name: string }[]
  page: number
  limit: number
}>(
  'hspt-submissions',
  () => {
    if (!selectedCycleId.value) {
      return Promise.resolve({ submissions: [], total: 0, applications: [], page: 1, limit })
    }
    const params = new URLSearchParams()
    params.set('cycleId', selectedCycleId.value)
    params.set('page', String(page.value))
    params.set('limit', String(limit))
    if (linkedFilter.value !== 'all') params.set('linked', linkedFilter.value)
    if (dpscdFilter.value !== 'all') params.set('dpscd', dpscdFilter.value)
    if (applicationFilter.value !== 'all') params.set('applicationId', applicationFilter.value)
    const q = search.value.trim()
    if (q) params.set('q', q)
    const sort = sorting.value[0]
    if (sort) {
      params.set('sort', sort.id)
      params.set('order', sort.desc ? 'desc' : 'asc')
    }
    return requestFetch(`/api/hspt/submissions?${params.toString()}`)
  },
  {
    default: () => ({ submissions: [], total: 0, applications: [], page: 1, limit }),
    watch: [selectedCycleId, linkedFilter, dpscdFilter, applicationFilter, search, page, sorting]
  }
)

const applicationItems = computed<SelectItem[]>(() => [
  { label: 'All applications', value: 'all' },
  ...(data.value?.applications || []).map(a => ({ label: a.name, value: a._id }))
])

watch([selectedCycleId, linkedFilter, dpscdFilter, applicationFilter, search, sorting], () => {
  page.value = 1
}, { deep: true })

const totalPages = computed(() => Math.ceil((data.value?.total || 0) / limit))

const UButton = resolveComponent('UButton')

function sortableColumn(id: string, label: string): TableColumn<SubmissionRow> {
  return {
    id,
    accessorKey: id,
    header: ({ column }) => h(UButton, {
      color: 'neutral',
      variant: 'ghost',
      label,
      icon: column.getIsSorted() ? (column.getIsSorted() === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow') : 'i-lucide-arrow-up-down',
      class: '-mx-2.5',
      onClick: () => column.toggleSorting(column.getIsSorted() === 'asc')
    })
  }
}

const columns: TableColumn<SubmissionRow>[] = [
  sortableColumn('submissionIdInt', 'Sub ID'),
  sortableColumn('fullName', 'Name'),
  sortableColumn('dob', 'DOB'),
  sortableColumn('studentNumber', 'Student #'),
  sortableColumn('dpscd', 'DPSCD'),
  { id: 'applicationName', accessorKey: 'applicationName', header: 'Application', enableSorting: false },
  { id: 'exam', header: 'Exam Result', enableSorting: false },
  { id: 'actions', header: 'Actions', enableSorting: false }
]

const slideoverOpen = ref(false)
const selectedSubmission = ref<SubmissionRow | null>(null)
const resultSearch = ref('')
const candidates = ref<UnlinkedResult[]>([])
const candidatesLoading = ref(false)
const actionLoading = ref<Set<string>>(new Set())
let resultSearchTimer: ReturnType<typeof setTimeout> | null = null
let resultSearchRequest = 0

async function loadCandidates() {
  if (!selectedCycleId.value || !selectedSubmission.value) return
  const requestId = ++resultSearchRequest
  candidatesLoading.value = true
  try {
    const results = await $fetch<UnlinkedResult[]>('/api/hspt/unlinked-results', {
      query: {
        cycleId: selectedCycleId.value,
        forSubmission: selectedSubmission.value.submissionId,
        q: resultSearch.value.trim(),
        limit: 50
      }
    })
    if (requestId === resultSearchRequest) candidates.value = results
  } catch (error: unknown) {
    if (requestId === resultSearchRequest) {
      const message = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Failed to load test results'
      toast.add({ title: message, color: 'error' })
    }
  } finally {
    if (requestId === resultSearchRequest) candidatesLoading.value = false
  }
}

function onResultSearch() {
  if (resultSearchTimer) clearTimeout(resultSearchTimer)
  resultSearchTimer = setTimeout(loadCandidates, 250)
}

function openLinkSlideover(submission: SubmissionRow) {
  selectedSubmission.value = submission
  resultSearch.value = ''
  candidates.value = []
  slideoverOpen.value = true
  loadCandidates()
}

async function linkResult(result: UnlinkedResult) {
  if (!selectedSubmission.value) return
  actionLoading.value.add(result._id)
  try {
    await $fetch(`/api/hspt/${result._id}/link`, { method: 'POST', body: { submissionId: selectedSubmission.value.submissionId } })
    toast.add({ title: `Linked ${result.firstName} ${result.lastName} to ${selectedSubmission.value.fullName}`, color: 'success' })
    candidates.value = candidates.value.filter(candidate => candidate._id !== result._id)
    await refresh()
  } catch (error: unknown) {
    const message = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Failed to link'
    toast.add({ title: message, color: 'error' })
  } finally {
    actionLoading.value.delete(result._id)
  }
}

const unlinkModalOpen = ref(false)
const selectedUnlink = ref<SubmissionRow | null>(null)

function openUnlinkModal(submission: SubmissionRow) {
  selectedUnlink.value = submission
  unlinkModalOpen.value = true
}

async function confirmUnlink() {
  if (!selectedUnlink.value?.hsptResultId) return
  const resultId = selectedUnlink.value.hsptResultId
  actionLoading.value.add(resultId)
  try {
    await $fetch(`/api/hspt/${resultId}/unlink`, { method: 'POST' })
    toast.add({ title: 'HSPT result unlinked', color: 'success' })
    unlinkModalOpen.value = false
    selectedUnlink.value = null
    await refresh()
  } catch (error: unknown) {
    const message = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Failed to unlink'
    toast.add({ title: message, color: 'error' })
  } finally {
    actionLoading.value.delete(resultId)
  }
}

onBeforeUnmount(() => {
  if (resultSearchTimer) clearTimeout(resultSearchTimer)
})
</script>

<template>
  <UContainer class="py-8">
    <PageHeader
      title="HSPT Submission Linking"
      help="hsptSubmissions"
      class="mb-6"
    />

    <div class="flex gap-2 mb-6">
      <UButton
        label="Test Results"
        icon="i-lucide-file-text"
        color="neutral"
        variant="outline"
        to="/hspt"
      />
      <UButton
        label="Submissions"
        icon="i-lucide-users"
        color="primary"
        variant="soft"
        to="/hspt/submissions"
      />
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 mb-6">
      <UFormField label="Cycle">
        <USelect
          v-model="selectedCycleId"
          :items="(cycles || []).map(c => ({ label: `${c.year} — ${c.name}`, value: c._id }))"
          placeholder="Select a cycle"
          class="w-full"
        />
      </UFormField>

      <UFormField label="Application">
        <USelect
          v-model="applicationFilter"
          :items="applicationItems"
          class="w-full"
        />
      </UFormField>

      <UFormField label="Exam Result">
        <USelect
          v-model="linkedFilter"
          :items="linkedItems"
          class="w-full"
        />
      </UFormField>

      <UFormField label="DPSCD">
        <USelect
          v-model="dpscdFilter"
          :items="dpscdItems"
          class="w-full"
        />
      </UFormField>

      <UFormField label="Search">
        <UInput
          v-model="search"
          placeholder="Name, DOB, student #, or Sub ID"
          class="w-full"
        />
      </UFormField>
    </div>

    <p class="text-sm text-muted mb-2">
      Showing {{ data?.submissions.length || 0 }} of {{ data?.total || 0 }} submissions
    </p>

    <HorizontalScroll>
      <UTable
        v-model:sorting="sorting"
        :sorting-options="{ manualSorting: true }"
        :data="data?.submissions || []"
        :columns="columns"
        :get-row-id="row => row.submissionId"
        :loading="status === 'pending'"
        empty="No submissions found for the 9th Grade or Current High School applications."
        class="border rounded-lg mb-4"
      >
        <template #submissionIdInt-cell="{ row }">
          {{ row.original.submissionIdInt ?? '—' }}
        </template>

        <template #studentNumber-cell="{ row }">
          {{ row.original.studentNumber || '—' }}
        </template>

        <template #dpscd-cell="{ row }">
          <UBadge
            :label="row.original.dpscd ? 'DPSCD' : 'No'"
            :color="row.original.dpscd ? 'primary' : 'neutral'"
            variant="subtle"
            :title="`DPSCD field: ${row.original.dpscdField || '—'}`"
          />
        </template>

        <template #exam-cell="{ row }">
          <UPopover
            v-if="row.original.hspt"
            mode="hover"
            enable-touch
            :open-delay="200"
          >
            <div class="text-sm cursor-help">
              <span class="font-medium underline decoration-dotted underline-offset-2">{{ row.original.hspt.firstName }} {{ row.original.hspt.lastName }}</span>
              <br>
              <span class="text-xs text-muted">Overall {{ row.original.hspt.overall.toFixed(2) }}{{ row.original.hsptMatchType ? ` · ${row.original.hsptMatchType}` : '' }}</span>
            </div>

            <template #content>
              <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 p-4 text-sm min-w-72">
                <dt class="text-muted">
                  Result ID
                </dt>
                <dd>{{ row.original.hspt.resultId ?? '—' }}</dd>
                <dt class="text-muted">
                  Name
                </dt>
                <dd>{{ row.original.hspt.firstName }} {{ row.original.hspt.lastName }}</dd>
                <dt class="text-muted">
                  Birth
                </dt>
                <dd>{{ row.original.hspt.birth || '—' }}</dd>
                <dt class="text-muted">
                  Overall
                </dt>
                <dd>{{ row.original.hspt.overall.toFixed(2) }}</dd>
                <dt class="text-muted">
                  Match type
                </dt>
                <dd>{{ row.original.hsptMatchType || '—' }}</dd>
              </dl>
            </template>
          </UPopover>
          <UBadge
            v-else
            label="Unlinked"
            color="warning"
            variant="subtle"
          />
        </template>

        <template #actions-cell="{ row }">
          <UButton
            v-if="row.original.hsptResultId"
            size="xs"
            color="neutral"
            variant="outline"
            label="Unlink"
            :loading="actionLoading.has(row.original.hsptResultId)"
            @click="openUnlinkModal(row.original)"
          />
          <div
            v-else
            class="flex items-center gap-2"
          >
            <UButton
              size="xs"
              color="primary"
              variant="outline"
              label="Find result"
              icon="i-lucide-search"
              @click="openLinkSlideover(row.original)"
            />
            <UBadge
              v-if="row.original.hasSuggestedMatch"
              label="Suggested match"
              color="info"
              variant="subtle"
            />
          </div>
        </template>
      </UTable>
    </HorizontalScroll>

    <div
      v-if="data?.submissions.length"
      class="flex items-center justify-between"
    >
      <UButton
        color="neutral"
        variant="outline"
        :disabled="page <= 1"
        @click="page--"
      >
        Previous
      </UButton>
      <span class="text-sm text-muted">
        Page {{ data.page }} of {{ totalPages }}
      </span>
      <UButton
        color="neutral"
        variant="outline"
        :disabled="page >= totalPages"
        @click="page++"
      >
        Next
      </UButton>
    </div>

    <USlideover
      v-model:open="slideoverOpen"
      :title="`Link test result — ${selectedSubmission?.fullName || ''}`"
      :description="`${selectedSubmission?.dob ? `DOB ${selectedSubmission.dob}` : 'No DOB on file'}${selectedSubmission?.studentNumber ? ` · Student #${selectedSubmission.studentNumber}` : ''}`"
    >
      <template #body>
        <UInput
          v-model="resultSearch"
          placeholder="Search name, DOB, or OptCd"
          icon="i-lucide-search"
          autofocus
          class="w-full mb-4"
          @update:model-value="onResultSearch"
        />

        <div
          v-if="candidatesLoading"
          class="flex justify-center py-8"
        >
          <UIcon
            name="i-lucide-loader-circle"
            class="animate-spin text-2xl text-muted"
          />
        </div>

        <ul
          v-else-if="candidates.length"
          class="divide-y divide-default"
        >
          <li
            v-for="candidate in candidates"
            :key="candidate._id"
            class="flex items-center justify-between gap-3 py-3"
          >
            <div class="min-w-0">
              <p class="text-sm font-medium truncate">
                {{ candidate.lastName }}, {{ candidate.firstName }}
              </p>
              <p class="text-xs text-muted">
                {{ candidate.birth || 'No DOB' }}
                · OptCd: {{ candidate.optCd || '—' }}
                <template v-if="candidate.resultId">
                  · Result {{ candidate.resultId }}
                </template>
                <template v-if="candidate.overall">
                  · Overall {{ candidate.overall.toFixed(2) }}
                </template>
              </p>
              <UBadge
                v-if="candidate.matchType"
                :label="candidate.matchType"
                color="info"
                variant="subtle"
                size="sm"
                class="mt-1"
              />
            </div>
            <UButton
              size="xs"
              label="Link"
              :loading="actionLoading.has(candidate._id)"
              @click="linkResult(candidate)"
            />
          </li>
        </ul>

        <p
          v-else
          class="text-sm text-muted text-center py-8"
        >
          No unlinked test results found.
        </p>
      </template>
    </USlideover>

    <UModal
      v-model:open="unlinkModalOpen"
      title="Unlink HSPT result?"
      description="This removes the association between the test result and this applicant."
    >
      <template #body>
        <p class="text-sm">
          Confirm that you want to unlink the result for
          <span class="font-medium">{{ selectedUnlink?.hspt ? `${selectedUnlink.hspt.firstName} ${selectedUnlink.hspt.lastName}` : selectedUnlink?.fullName }}</span>
          from {{ selectedUnlink?.fullName }}.
        </p>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton
            label="Cancel"
            color="neutral"
            variant="outline"
            @click="unlinkModalOpen = false"
          />
          <UButton
            label="Confirm Unlink"
            color="error"
            :loading="actionLoading.has(selectedUnlink?.hsptResultId || '')"
            @click="confirmUnlink"
          />
        </div>
      </template>
    </UModal>
  </UContainer>
</template>
