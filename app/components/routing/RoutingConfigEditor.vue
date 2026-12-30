<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { SelectItem } from '@nuxt/ui'
import ActionListEditor from './ActionListEditor.vue'
import ConditionGroupEditor from './ConditionGroupEditor.vue'
import OutcomeRulesEditor from './OutcomeRulesEditor.vue'
import ReferenceSelect from './ReferenceSelect.vue'
import StatusRulesEditor from './StatusRulesEditor.vue'
import { routingSectionPresence } from './routingSectionPresence'

const props = defineProps<{
  modelValue: any
  references: { stages: SelectItem[], fields: SelectItem[], rounds: SelectItem[], labels: SelectItem[], users: SelectItem[], schools?: SelectItem[], groups?: SelectItem[], reviewFields: Array<{ stageId: string, fields: SelectItem[] }> }
}>()
const emit = defineEmits<{ 'update:modelValue': [value: any] }>()
const config = computed(() => props.modelValue || { enabled: false, statusRules: [], outcomeRules: [], entryActions: [], exitActions: [] })
const sectionPresence = computed(() => routingSectionPresence(config.value))
const statusItems = computed(() => Object.entries(config.value.statusLabels || {}).map(([status, labelId]) => ({ status, labelId })))
const statusLabelKeys = ref<string[]>([])
watch(() => statusItems.value.length, (length) => {
  while (statusLabelKeys.value.length < length) statusLabelKeys.value.push(crypto.randomUUID())
  statusLabelKeys.value.length = length
}, { immediate: true })
function update(patch: Record<string, unknown>) {
  emit('update:modelValue', { ...config.value, ...patch })
}
function addStatusLabel() {
  statusLabelKeys.value.push(crypto.randomUUID())
  update({ statusLabels: { ...(config.value.statusLabels || {}), 'New status': '' } })
}
function updateStatusLabel(status: string, labelId: string, oldStatus: string) {
  const labels: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(config.value.statusLabels || {})) {
    labels[key === oldStatus ? status : key] = key === oldStatus ? labelId : value
  }
  update({ statusLabels: labels })
}
function removeStatusLabel(index: number) {
  const labels = Object.fromEntries(Object.entries(config.value.statusLabels || {}).filter((_, i) => i !== index))
  statusLabelKeys.value.splice(index, 1)
  update({ statusLabels: labels })
}
</script>

<template>
  <div class="space-y-3">
    <div class="rounded-lg border p-3 flex items-center justify-between">
      <div>
        <p class="font-medium">
          Routing enabled
        </p>
        <p class="text-sm text-muted">
          Allow this stage’s published routing rules to be used for stage-move decisions.
        </p>
      </div>
      <UCheckbox
        :model-value="config.enabled"
        @update:model-value="value => update({ enabled: Boolean(value) })"
      />
    </div>

    <details
      open
      class="rounded-lg border p-4"
    >
      <summary class="cursor-pointer font-medium">
        Required When
        <UBadge
          :label="sectionPresence.requiredWhen ? 'Configured' : 'Not configured'"
          :color="sectionPresence.requiredWhen ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-3">
        <p class="text-sm text-muted">
          The conditions that make this stage required for a submission.
        </p>
        <ConditionGroupEditor
          :model-value="config.requiredWhen || { operator: 'and', conditions: [] }"
          :references="references"
          title="Stage is required when"
          @update:model-value="update({ requiredWhen: $event })"
        />
      </div>
    </details>

    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium">
        Status Rules
        <UBadge
          :label="sectionPresence.statusRules ? 'Configured' : 'Not configured'"
          :color="sectionPresence.statusRules ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-3">
        <p class="text-sm text-muted">
          Set this stage’s status using the first matching rule. Statuses are updated for submissions during the review completion refresh job.
        </p>
        <StatusRulesEditor
          :model-value="config.statusRules || []"
          :references="references"
          :allowed-statuses="config.allowedStatuses"
          @update:model-value="update({ statusRules: $event })"
        />
      </div>
    </details>

    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium">
        Status Labels
        <UBadge
          :label="sectionPresence.statusLabels ? 'Configured' : 'Not configured'"
          :color="sectionPresence.statusLabels ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-2">
        <p class="text-sm text-muted">
          Associate a stage status with a submission label.
        </p>
        <p
          v-if="!statusItems.length"
          class="text-sm text-muted"
        >
          No status-label mappings configured.
        </p>
        <div
          v-for="(item, index) in statusItems"
          :key="statusLabelKeys[index] ?? index"
          class="grid grid-cols-[1fr_1fr_auto] gap-2 items-center"
        >
          <UInput
            :model-value="item.status"
            placeholder="Status"
            @update:model-value="(value: unknown) => updateStatusLabel(String(value), String(item.labelId), item.status)"
          />
          <ReferenceSelect
            :model-value="String(item.labelId || '')"
            :items="references.labels"
            placeholder="Label"
            @update:model-value="(value: unknown) => updateStatusLabel(item.status, String(value), item.status)"
          />
          <UButton
            icon="i-lucide-trash-2"
            size="xs"
            color="error"
            variant="ghost"
            aria-label="Remove status label"
            @click="removeStatusLabel(index)"
          />
        </div>
        <UButton
          size="sm"
          label="Add status label"
          color="neutral"
          variant="outline"
          @click="addStatusLabel"
        />
      </div>
    </details>

    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium">
        Outcome Rules
        <UBadge
          :label="sectionPresence.outcomeRules ? 'Configured' : 'Not configured'"
          :color="sectionPresence.outcomeRules ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-3">
        <p class="text-sm text-muted">
          Choose a destination stage when a rule matches. Otherwise, the submission moves to its next required, incomplete stage if an eligible stage is available.
        </p>
        <OutcomeRulesEditor
          :model-value="config.outcomeRules || []"
          :references="references"
          @update:model-value="update({ outcomeRules: $event })"
        />
      </div>
    </details>

    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium">
        Entry Actions
        <UBadge
          :label="sectionPresence.entryActions ? 'Configured' : 'Not configured'"
          :color="sectionPresence.entryActions ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-3">
        <p class="text-sm text-muted">
          Set up conditional actions for when a submission enters this stage.
        </p>
        <ActionListEditor
          :model-value="config.entryActions || []"
          :references="references"
          title="entry"
          @update:model-value="update({ entryActions: $event })"
        />
      </div>
    </details>

    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium">
        Exit Actions
        <UBadge
          :label="sectionPresence.exitActions ? 'Configured' : 'Not configured'"
          :color="sectionPresence.exitActions ? 'success' : 'neutral'"
          variant="subtle"
          size="sm"
          class="ms-2 align-middle"
        />
      </summary>
      <div class="pt-4 space-y-3">
        <p class="text-sm text-muted">
          Set up conditional actions for when a submission leaves this stage.
        </p>
        <ActionListEditor
          :model-value="config.exitActions || []"
          :references="references"
          title="exit"
          @update:model-value="update({ exitActions: $event })"
        />
      </div>
    </details>
  </div>
</template>
