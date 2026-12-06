<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import {
  parseVectorAvatar,
  resolveDirectOrStoredImageUrl,
} from '@/components/companion/avatarCatalog'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import { hasCubismCoreGlobal, planAvatar, type AvatarKind } from '@/pets/avatarKind'
import { live2dSdkState } from '@/pets/live2dRuntimeLoader'

/**
 * One agent's face (backwards-compatible wrapper for pixel pets, Live2D, vector characters, and
 * custom uploaded images).
 *
 * - Vector presets (`vector:<shape>:<color>`) and custom images (`img:<id>` or URL) delegate
 *   directly to `CompanionAvatar`.
 * - Installed 8-frame pixel pet sprite sheets render frame (0, 0) via CSS crop.
 * - Unconfigured, Live2D-without-inline-canvas, or missing-sprite states render a deterministic
 *   vector silhouette hashed from `agentId` / `instanceKey` / `alt` — eliminating gray `<PawPrint />`
 *   and generic `<Layers />` fallbacks while preserving existing data fields.
 */
const props = withDefaults(defineProps<{
  instanceKey?: string
  agentId?: string | null
  petSlug?: string
  /** Which renderer this avatar needs; preserved for backwards compatibility with pixel/Live2D callers. */
  avatarKind?: AvatarKind
  /** Width in pixels; sprite frames follow 192:208 while vector/image avatars render square. */
  size?: number
  alt?: string
}>(), {
  instanceKey: '',
  agentId: null,
  petSlug: '',
  avatarKind: 'sprite',
  size: 20,
  alt: '',
})

const { t } = useI18n()
const { urlForSlug, resolveInstanceAvatar, revision } = useAgentAvatars()
const resolvedSlug = ref(props.petSlug)
const spriteBroken = ref(false)

async function sync() {
  if (props.petSlug) {
    resolvedSlug.value = props.petSlug
    return
  }
  if (!props.instanceKey) {
    resolvedSlug.value = ''
    return
  }
  resolvedSlug.value = await resolveInstanceAvatar(props.instanceKey, props.agentId) ?? ''
}

watch(
  () => [props.petSlug, props.instanceKey, props.agentId, revision.value] as const,
  () => {
    spriteBroken.value = false
    void sync()
  },
  { immediate: true },
)

const isVectorOrImage = computed(() => (
  Boolean(parseVectorAvatar(resolvedSlug.value))
  || Boolean(resolveDirectOrStoredImageUrl(resolvedSlug.value))
))

const url = computed(() => (isVectorOrImage.value ? '' : urlForSlug(resolvedSlug.value)))
const sdkReady = computed(() => hasCubismCoreGlobal() || live2dSdkState.value.ready)
const plan = computed(() => (
  isVectorOrImage.value
    ? { kind: 'none' as const, ready: false as const, reason: 'no_avatar' as const }
    : planAvatar(props.avatarKind, resolvedSlug.value, null, { live2dSdkReady: sdkReady.value })
))
const showSprite = computed(() => plan.value.kind === 'sprite' && Boolean(url.value) && !spriteBroken.value)
const fallbackSeed = computed(() => props.agentId || props.instanceKey || props.alt || resolvedSlug.value || null)
const live2dTitle = computed(() => {
  if (plan.value.kind !== 'live2d') return undefined
  return plan.value.ready ? (props.alt || 'Live2D') : t('settings.companions.live2d.unavailableShort')
})
</script>

<template>
  <span
    class="agent-pet-avatar"
    :class="{ 'agent-pet-avatar--square': !showSprite }"
    :style="{ '--agent-avatar-size': `${size}px` }"
    :data-pet-slug="resolvedSlug || undefined"
    :data-avatar-kind="isVectorOrImage ? 'companion' : plan.kind"
    :title="live2dTitle"
    aria-hidden="true"
  >
    <img
      v-if="showSprite"
      :src="url"
      :alt="alt"
      draggable="false"
      @error="spriteBroken = true"
    />
    <CompanionAvatar
      v-else
      :avatar="isVectorOrImage ? resolvedSlug : null"
      :companion-id="fallbackSeed"
      :name="alt || null"
      :size="size"
      :alt="alt"
    />
  </span>
</template>

<style scoped>
.agent-pet-avatar {
  position: relative;
  display: inline-block;
  flex: none;
  width: var(--agent-avatar-size);
  aspect-ratio: 192 / 208;
  overflow: hidden;
  vertical-align: middle;
}

.agent-pet-avatar--square {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1 / 1;
  overflow: visible;
}

/*
 * The sheet is 8 frames wide; at 800% the image is exactly eight boxes wide, so the crop is
 * whatever sits at the box's origin. It must be pinned there — a flex/grid centring context
 * would centre the oversized image instead and show a frame from the middle of the atlas.
 */
.agent-pet-avatar > img {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: 800%;
  max-width: none;
  height: auto;
  image-rendering: pixelated;
  user-select: none;
  pointer-events: none;
}
</style>
