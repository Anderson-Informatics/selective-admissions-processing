<script setup lang="ts">
import type { SelectItem } from '@nuxt/ui'

const toast = useToast()
const { data: labelOptions } = await useFetch<SelectItem[]>('/api/routing/labels', { default: () => [] })

const rawIds = ref('')
const selectedLabelIds = ref<string[]>([])
const action = ref<'add' | 'remove'>('add')
const unknownTokens = ref<string[]>([])
const applying = ref(false)

const parsedIds = computed(() => {
  const seen = new Set<string>()
  for (const token of rawIds.value.split(/[\s,;]+/)) {
    const trimmed = token.trim()
    if (trimmed) seen.add(trimmed)
  }
  return [...seen]
})

const numericCount = computed(() => parsedIds.value.filter(token => /^\d+$/.test(token)).length)

async function apply() {
  if (!parsedIds.value.length || !selectedLabelIds.value.length) return
  applying.value = true
  unknownTokens.value = []
  try {
    const result = await $fetch<{ jobId: string, resolved: number, unknown: string[] }>('/api/labels/apply', {
      method: 'POST',
      body: { ids: parsedIds.value, labelIds: selectedLabelIds.value, action: action.value }
    })
    unknownTokens.value = result.unknown
    toast.add({
      title: `Bulk label ${action.value === 'add' ? 'apply' : 'remove'} job queued for ${result.resolved} submissions`,
      description: 'Follow progress on the Jobs page.',
      color: 'success'
    })
  } catch (error: unknown) {
    const message = (error as { data?: { statusMessage?: string } }).data?.statusMessage || 'Apply failed'
    toast.add({ title: message, color: 'error' })
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <UContainer class="space-y-6 py-8">
    <PageHeader
      title="Bulk Labels"
      help="bulkLabels"
    />

    <UCard>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField
          label="Submission IDs"
          :help="`${parsedIds.length} IDs parsed (${numericCount} numeric submission numbers, ${parsedIds.length - numericCount} submission UUIDs)`"
        >
          <UTextarea
            v-model="rawIds"
            class="w-full"
            :rows="10"
            placeholder="Paste submission IDs — one per line, or separated by commas or spaces. Numeric submission numbers and Submittable UUIDs both work."
          />
        </UFormField>
        <div class="space-y-4">
          <UFormField label="Action">
            <URadioGroup
              v-model="action"
              :items="[{ label: 'Add labels', value: 'add' }, { label: 'Remove labels', value: 'remove' }]"
              orientation="horizontal"
            />
          </UFormField>
          <UFormField :label="action === 'add' ? 'Labels to apply' : 'Labels to remove'">
            <USelectMenu
              v-model="selectedLabelIds"
              :items="labelOptions || []"
              value-key="value"
              multiple
              class="w-full"
              placeholder="Select labels"
            />
          </UFormField>
          <UButton
            :label="action === 'add' ? 'Apply labels' : 'Remove labels'"
            icon="i-lucide-tags"
            color="primary"
            :loading="applying"
            :disabled="!parsedIds.length || !selectedLabelIds.length"
            @click="apply"
          />
        </div>
      </div>
    </UCard>

    <UAlert
      v-if="unknownTokens.length"
      color="warning"
      variant="subtle"
      :title="`${unknownTokens.length} ID(s) could not be resolved`"
      :description="unknownTokens.join(', ')"
    />
  </UContainer>
</template>
