<script setup lang="ts">
import type { DecisionResult } from '../../../server/utils/decisionScoring'
import type { DecisionWorkflowStatus } from '../../../server/models/ScoreRecord'

defineProps<{ decision: DecisionResult, status?: DecisionWorkflowStatus | null, fingerprint?: string | null, compiledAt?: string }>()

const statusLabels: Record<DecisionWorkflowStatus['status'], string> = {
  inputs_incomplete: 'Inputs incomplete',
  awaiting_stage: 'Not in School Decision',
  awaiting_assignment: 'Awaiting assignments',
  awaiting_reviews: 'Awaiting reviews',
  complete: 'Complete',
  configuration_incomplete: 'Configuration incomplete'
}
</script>

<template>
  <details class="text-sm min-w-72 max-w-xl">
    <summary class="cursor-pointer">
      {{ decision.proposed ? `Proposed: ${decision.proposed.schoolName} (choice ${decision.proposed.rank})` : 'No definitive proposal' }}
      <span
        v-if="decision.needsAttention"
        class="text-warning"
      > — Review warnings</span>
    </summary>

    <div class="my-3 space-y-2">
      <p class="text-muted">
        Snapshot only — placements are not finalized here.
        <span v-if="compiledAt">Generated: {{ compiledAt }}</span>
      </p>
      <p v-if="status">
        Status: <strong>{{ statusLabels[status.status] }}</strong>
      </p>
      <p
        v-else
        class="text-muted"
      >
        Decision status is unavailable until the next score compilation.
      </p>
      <p v-if="!decision.proposed && decision.candidate">
        Known acceptance candidate: {{ decision.candidate.schoolName }} — resolve warnings before proposing.
      </p>
    </div>

    <div
      v-if="status?.schools.length"
      class="border rounded-lg divide-y"
    >
      <div
        v-for="school in status.schools"
        :key="school.schoolId"
        class="p-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]"
      >
        <div>
          <div class="font-medium">
            {{ school.rank ? `Choice ${school.rank}: ` : '' }}{{ school.schoolName }}
          </div>
          <div class="text-xs text-muted">
            Primary reviewer: {{ school.primaryUserId || 'Not configured' }}
          </div>
        </div>
        <UBadge
          :label="school.assigned ? 'Assigned' : 'Not assigned'"
          :color="school.assigned ? 'success' : 'warning'"
          variant="subtle"
          class="self-center"
        />
        <UBadge
          :label="school.completed ? 'Review complete' : 'Review pending'"
          :color="school.completed ? 'success' : 'warning'"
          variant="subtle"
          class="self-center"
        />
        <UBadge
          :label="decision.schools.find(item => item.schoolId === school.schoolId)?.outcome || 'pending'"
          color="neutral"
          variant="subtle"
          class="self-center"
        />
      </div>
    </div>

    <div
      v-if="decision.waitlists?.length"
      class="mt-3"
    >
      <p class="font-medium">
        Waitlists
      </p>
      <p class="text-muted">
        {{ decision.waitlists.map(item => `${item.rank ?? 'Unranked'}: ${item.schoolName}${item.aboveProposal ? ' (above proposal)' : ''}`).join('; ') }}
      </p>
    </div>

    <ul
      v-if="decision.diagnostics.length"
      class="text-warning list-disc pl-4 mt-3"
    >
      <li
        v-for="warning in decision.diagnostics"
        :key="warning"
      >
        {{ warning }}
      </li>
    </ul>
    <p
      v-if="fingerprint"
      class="text-muted break-all mt-3"
    >
      Configuration: {{ fingerprint }}
    </p>
  </details>
</template>
