import { reactive } from 'vue'

/**
 * Per-session skip-confirmation registry shared by SubAgentControlComposer
 * and SideChatPanel's main-thread send action.
 */
const skippedKeys = reactive(new Set<string>())

export function isConfirmSkipped(scopeKey: string): boolean {
  return skippedKeys.has(scopeKey)
}

export function setConfirmSkipped(scopeKey: string, skipped: boolean): void {
  if (skipped) skippedKeys.add(scopeKey)
  else skippedKeys.delete(scopeKey)
}

export function resetConfirmSkippedForTests(): void {
  skippedKeys.clear()
}
