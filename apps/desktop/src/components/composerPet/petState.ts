import type { AvatarKind, CanonicalAvatarKind } from '@/pets/avatarKind'
import { normalizeAvatarKind } from '@/pets/avatarKind'

export const COMPOSER_PET_HIDDEN_STORAGE_KEY = 'tinadec.composerPet.hidden.v1'

export type ComposerPetActivityState =
  | 'idle'
  | 'working'
  | 'thinking'
  | 'approval'
  | 'completed'
  | 'sleeping'

export type ComposerPetFacing = 'left' | 'right'

export interface ComposerWhisperMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
  createdAt?: string | number
}

export const DEFAULT_WHISPER_SUGGESTIONS: readonly string[] = [
  'Explain current step',
  'Summarize changes',
  'Save a note',
]

export function readComposerPetHidden(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    if (!target) return false
    const raw = target.getItem(COMPOSER_PET_HIDDEN_STORAGE_KEY)
    return raw === '1' || raw === 'true'
  } catch {
    return false
  }
}

export function writeComposerPetHidden(
  hidden: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    if (!target) return
    target.setItem(COMPOSER_PET_HIDDEN_STORAGE_KEY, hidden ? '1' : '0')
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
}

export function resolveComposerPresenceFormat(
  kind: AvatarKind | null | undefined,
): CanonicalAvatarKind {
  return normalizeAvatarKind(kind) ?? 'pet'
}

export function isActiveWorkState(state: ComposerPetActivityState): boolean {
  return state === 'working' || state === 'thinking'
}

export function clampPatrolPercent(value: number, min = 8, max = 76): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}
