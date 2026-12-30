<script setup lang="ts">
import { REPRESENTATIVE_GROUPS, representativeGroupLabel } from '../../../shared/representativeGroups'

interface School { id: string, name: string, aliases: string[], active: boolean }
interface Representative { userId: string, schoolIds: string[], groups?: string[], schoolPrimaryGroups?: Record<string, string[]>, active: boolean }
interface Authority { schoolId: string, userId: string, applicationId: string, version: number }
interface Member { userId: string, name: string, firstName?: string, lastName?: string, title?: string, email?: string }
interface Directory { choiceSuggestions: string[], schools: School[], representatives: Representative[], members: Member[], authorities: Authority[], effectiveAuthorities: Authority[] }
const toast = useToast()
const { data: directory, refresh } = await useFetch<Directory>('/api/admin/schools')
const school = reactive({ id: '', name: '', aliases: '', active: true })
const associate = reactive({ schoolId: '', userIds: [] as string[] })
const schoolFilter = ref('')
const saving = ref(false)
const suggestedChoice = ref('')
const schools = computed(() => (directory.value?.schools || []).map(item => ({ label: `${item.name}${item.active ? '' : ' (inactive)'}`, value: item.id })))
const memberById = computed(() => new Map((directory.value?.members || []).map(item => [item.userId, item])))
const members = computed(() => {
  const entries = new Map((directory.value?.members || []).map(item => [item.userId, { label: [item.name || item.userId, item.title, item.email].filter(Boolean).join(' - '), value: item.userId }]))
  for (const rep of directory.value?.representatives || []) if (!entries.has(rep.userId)) entries.set(rep.userId, { label: `${rep.userId} (metadata missing)`, value: rep.userId })
  return [...entries.values()]
})
const repById = computed(() => new Map((directory.value?.representatives || []).map(rep => [rep.userId, rep])))
const primaryGroupsFor = (userId: string, schoolId: string) => repById.value.get(userId)?.schoolPrimaryGroups?.[schoolId] || []
interface AssociationRow { userId: string, schoolId: string, schoolName: string, member?: Member, active: boolean, isAuthority: boolean }
const associationRows = computed<AssociationRow[]>(() => (directory.value?.representatives || []).flatMap(rep => rep.schoolIds.map(schoolId => ({
  userId: rep.userId,
  schoolId,
  schoolName: schools.value.find(item => item.value === schoolId)?.label || schoolId,
  member: memberById.value.get(rep.userId),
  active: rep.active,
  isAuthority: (rep.schoolPrimaryGroups?.[schoolId] || []).includes('decision')
}))))
const filteredAssociations = computed(() => schoolFilter.value ? associationRows.value.filter(row => row.schoolId === schoolFilter.value) : associationRows.value)
const associationColumns = [
  { accessorKey: 'name', header: 'Full name' },
  { accessorKey: 'firstName', header: 'First' },
  { accessorKey: 'lastName', header: 'Last' },
  { accessorKey: 'title', header: 'Title' },
  { accessorKey: 'email', header: 'Email' },
  { accessorKey: 'schoolName', header: 'School' },
  { id: 'groups', header: 'Group', enableSorting: false },
  { id: 'authority', header: 'Authority', enableSorting: false },
  { id: 'actions', header: '', enableSorting: false }
]
async function save(url: string, body: Record<string, unknown>) {
  saving.value = true
  try {
    await $fetch(url, { method: 'POST', body })
    await refresh()
    toast.add({ title: 'School directory saved', color: 'success' })
  } catch (error) {
    toast.add({ title: (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not save school directory', color: 'error' })
  } finally { saving.value = false }
}
function editSchool(item: School) {
  Object.assign(school, { ...item, aliases: item.aliases.join('\n') })
}
async function associateMembers() {
  if (!associate.schoolId || !associate.userIds.length) return
  saving.value = true
  try {
    await Promise.all(associate.userIds.map((userId) => {
      const existing = directory.value?.representatives.find(rep => rep.userId === userId)
      const schoolIds = [...new Set([...(existing?.schoolIds || []), associate.schoolId])]
      return $fetch('/api/admin/school-representatives', { method: 'POST', body: { userId, schoolIds, groups: existing?.groups || [], schoolPrimaryGroups: existing?.schoolPrimaryGroups || {}, active: existing?.active ?? true } })
    }))
    associate.userIds = []
    await refresh()
    toast.add({ title: 'Representatives associated', color: 'success' })
  } catch (error) {
    toast.add({ title: (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Could not save school directory', color: 'error' })
  } finally { saving.value = false }
}
async function removeAssociation(row: AssociationRow) {
  const rep = repById.value.get(row.userId)
  if (!rep) return
  const schoolPrimaryGroups = Object.fromEntries(Object.entries(rep.schoolPrimaryGroups || {})
    .filter(([schoolId]) => schoolId !== row.schoolId))
  await save('/api/admin/school-representatives', {
    userId: row.userId,
    schoolIds: rep.schoolIds.filter(id => id !== row.schoolId),
    groups: rep.groups || [],
    schoolPrimaryGroups,
    active: rep.active
  })
}
const groupItems = REPRESENTATIVE_GROUPS.map(group => ({ label: group.label as string, value: group.value as string }))
const primaryGroupItems = (row: AssociationRow) => (repById.value.get(row.userId)?.groups || [])
  .map(group => ({ label: `Primary - ${representativeGroupLabel(group)}`, value: group }))
async function setGroups(userId: string, selected: unknown[]) {
  const rep = repById.value.get(userId)
  const groups = (selected || []).map(String)
  const schoolPrimaryGroups = Object.fromEntries(Object.entries(rep?.schoolPrimaryGroups || {})
    .map(([schoolId, primary]) => [schoolId, (primary || []).filter(group => groups.includes(group))] as [string, string[]])
    .filter(([, primary]) => primary.length))
  await updateRepresentative(userId, { groups, schoolPrimaryGroups })
}
async function setPrimaryGroups(userId: string, schoolId: string, selected: unknown[]) {
  const rep = repById.value.get(userId)
  const selectedGroups = (selected || []).map(String)
  const schoolPrimaryGroups = Object.fromEntries(Object.entries(rep?.schoolPrimaryGroups || {})
    .filter(([id]) => id !== schoolId))
  if (selectedGroups.length) schoolPrimaryGroups[schoolId] = selectedGroups
  await updateRepresentative(userId, { schoolPrimaryGroups })
}
async function updateRepresentative(userId: string, patch: Partial<Representative>) {
  const rep = repById.value.get(userId)
  if (!rep) return
  await save('/api/admin/school-representatives', {
    userId,
    schoolIds: rep.schoolIds,
    groups: rep.groups || [],
    schoolPrimaryGroups: rep.schoolPrimaryGroups || {},
    active: rep.active,
    ...patch
  })
}
</script>

<template>
  <UCard class="space-y-4">
    <template #header>
      <h2 class="font-semibold">
        Schools and Submittable representatives
      </h2>
    </template>
    <p class="text-sm text-muted">
      These associations do not create site accounts or grant access. School names and aliases match application choices exactly, ignoring case and extra whitespace.
    </p>
    <div class="grid gap-6 lg:grid-cols-2 mt-4">
      <section class="space-y-3">
        <h3 class="font-medium">
          Shared schools
        </h3>
        <div class="flex flex-wrap gap-2">
          <UButton
            v-for="item in directory?.schools"
            :key="item.id"
            variant="soft"
            :label="`${item.name}${item.active ? '' : ' (inactive)'}`"
            @click="editSchool(item)"
          />
          <UButton
            label="New school"
            variant="outline"
            @click="Object.assign(school, { id: '', name: '', aliases: '', active: true })"
          />
        </div>
        <UFormField label="School name">
          <UInput
            v-model="school.name"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Observed school choices (selected cycle; suggestions only)">
          <div class="flex gap-2">
            <USelectMenu
              v-model="suggestedChoice"
              :items="directory?.choiceSuggestions || []"
              class="w-full"
            />
            <UButton
              label="Add alias"
              :disabled="!suggestedChoice"
              @click="school.aliases = [school.aliases, suggestedChoice].filter(Boolean).join('\n')"
            />
          </div>
        </UFormField>
        <UFormField label="Choice aliases (one per line)">
          <UTextarea
            v-model="school.aliases"
            class="w-full"
          />
        </UFormField>
        <UCheckbox
          v-model="school.active"
          label="Active school"
        />
        <UButton
          label="Save school"
          :loading="saving"
          :disabled="!school.name.trim()"
          @click="save('/api/admin/schools', { ...school, id: school.id || undefined, aliases: school.aliases.split('\n').map(value => value.trim()).filter(Boolean) })"
        />
      </section>
      <section class="space-y-3 lg:col-span-2">
        <h3 class="font-medium">
          Shared representative affiliations
        </h3>
        <p class="text-sm text-muted">
          The authoritative decision-maker for a school is the representative marked <em>Primary - Decision</em> in that school's row. Each school and group can have at most one primary.
        </p>
        <div class="flex flex-wrap items-end gap-3">
          <UFormField label="School">
            <USelect
              v-model="associate.schoolId"
              :items="schools"
              value-key="value"
              class="w-64"
            />
          </UFormField>
          <UFormField
            label="Submittable team members"
            class="grow min-w-64"
          >
            <USelectMenu
              v-model="associate.userIds"
              :items="members"
              value-key="value"
              multiple
              class="w-full"
            />
          </UFormField>
          <UButton
            label="Associate members"
            icon="i-lucide-user-plus"
            :loading="saving"
            :disabled="!associate.schoolId || !associate.userIds.length"
            @click="associateMembers"
          />
        </div>
        <UFormField
          label="Filter by school"
          class="max-w-64"
        >
          <USelect
            :model-value="schoolFilter || '__all__'"
            :items="[{ label: 'All schools', value: '__all__' }, ...schools]"
            value-key="value"
            class="w-full"
            @update:model-value="schoolFilter = $event === '__all__' ? '' : String($event)"
          />
        </UFormField>
        <HorizontalScroll>
          <UTable
            :data="filteredAssociations"
            :columns="associationColumns"
          >
            <template #name-cell="{ row }">
              <span>{{ row.original.member?.name || row.original.userId }}</span>
              <UBadge
                v-if="!row.original.active"
                label="inactive"
                color="neutral"
                variant="subtle"
                class="ml-2"
              />
            </template>
            <template #firstName-cell="{ row }">
              {{ row.original.member?.firstName || '—' }}
            </template>
            <template #lastName-cell="{ row }">
              {{ row.original.member?.lastName || '—' }}
            </template>
            <template #title-cell="{ row }">
              {{ row.original.member?.title || '—' }}
            </template>
            <template #email-cell="{ row }">
              {{ row.original.member?.email || '—' }}
            </template>
            <template #groups-cell="{ row }">
              <USelectMenu
                :model-value="directory?.representatives.find(rep => rep.userId === row.original.userId)?.groups || []"
                :items="groupItems"
                value-key="value"
                multiple
                placeholder="Groups"
                size="sm"
                class="min-w-44"
                @update:model-value="setGroups(row.original.userId, Array.isArray($event) ? $event : [])"
              />
            </template>
            <template #authority-cell="{ row }">
              <USelectMenu
                :model-value="primaryGroupsFor(row.original.userId, row.original.schoolId)"
                :items="primaryGroupItems(row.original)"
                value-key="value"
                multiple
                placeholder="—"
                size="sm"
                class="min-w-44"
                :disabled="!primaryGroupItems(row.original).length"
                @update:model-value="setPrimaryGroups(row.original.userId, row.original.schoolId, Array.isArray($event) ? $event : [])"
              />
            </template>
            <template #actions-cell="{ row }">
              <UTooltip text="Remove this school association">
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  :loading="saving"
                  @click="removeAssociation(row.original)"
                />
              </UTooltip>
            </template>
          </UTable>
        </HorizontalScroll>
      </section>
    </div>
  </UCard>
</template>
