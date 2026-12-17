import { computed, ref } from 'vue'
import {
  activeCompanions,
  mainCompanion,
  selectCompanion,
  selectedCompanionId,
} from '@/lib/companionStore'
import type { CompanionSummary } from '@/lib/companionApi'

export type WelcomeIntentMode = 'project' | 'companion'

const intentMode = ref<WelcomeIntentMode>('project')

export function setWelcomeIntentMode(mode: WelcomeIntentMode): void {
  intentMode.value = mode
}

export function toggleWelcomeIntentMode(): void {
  intentMode.value = intentMode.value === 'project' ? 'companion' : 'project'
}

export function selectWelcomeCompanion(companionId: string): void {
  selectCompanion(companionId)
  intentMode.value = 'companion'
}

export function resetWelcomeIntent(): void {
  intentMode.value = 'project'
}

export function useWelcomeIntent() {
  const mode = computed<WelcomeIntentMode>(() => intentMode.value)
  const isCompanionMode = computed(() => intentMode.value === 'companion')
  const isProjectMode = computed(() => intentMode.value === 'project')

  const availableCompanions = computed<CompanionSummary[]>(() => activeCompanions.value)

  const activeCompanion = computed<CompanionSummary | null>(() => {
    const id = selectedCompanionId.value
    if (id) {
      const found = availableCompanions.value.find((item) => item.id === id)
      if (found) return found
    }
    return mainCompanion.value ?? availableCompanions.value[0] ?? null
  })

  return {
    mode,
    isCompanionMode,
    isProjectMode,
    companions: availableCompanions,
    activeCompanion,
    setMode: setWelcomeIntentMode,
    toggleMode: toggleWelcomeIntentMode,
    selectCompanion: selectWelcomeCompanion,
    reset: resetWelcomeIntent,
  }
}
