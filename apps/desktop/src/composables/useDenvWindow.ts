import { onBeforeUnmount, onMounted, readonly, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNotifications } from '@/composables/useNotifications'

const INITIAL_STATUS: DenvStatus = {
  open: false,
  focused: false,
  source: null,
  version: null,
  url: null,
  bundleAvailable: false,
}

const statusRef = ref<DenvStatus>({ ...INITIAL_STATUS })
const openingRef = ref(false)

let subscriberCount = 0
let unsubscribeIpc: (() => void) | null = null
let hydrated = false

function getDenvApi(): DenvApi | undefined {
  if (typeof window === 'undefined') return undefined
  return window.tinadec?.denv
}

function applyStatus(next: Partial<DenvStatus> | null | undefined): void {
  if (!next) return
  statusRef.value = {
    open: Boolean(next.open),
    focused: Boolean(next.focused),
    source: next.source ?? null,
    version: next.version ?? null,
    url: next.url ?? null,
    bundleAvailable: Boolean(next.bundleAvailable),
    ...(next.reason !== undefined ? { reason: next.reason } : {}),
    ...(next.message !== undefined ? { message: next.message } : {}),
  }
}

function attachListener(): void {
  const api = getDenvApi()
  if (!api) return
  if (!unsubscribeIpc && typeof api.onStatusChanged === 'function') {
    unsubscribeIpc = api.onStatusChanged((next) => {
      applyStatus(next)
    })
  }
  if (!hydrated && typeof api.status === 'function') {
    hydrated = true
    void api.status().then(
      (next) => applyStatus(next),
      () => { /* Best-effort initial status probe; stay calm on failure. */ },
    )
  }
}

function detachListenerIfUnused(): void {
  if (subscriberCount > 0) return
  unsubscribeIpc?.()
  unsubscribeIpc = null
  hydrated = false
}

export function useDenvWindow() {
  const { t } = useI18n()
  const { notify } = useNotifications()

  onMounted(() => {
    subscriberCount += 1
    attachListener()
  })

  onBeforeUnmount(() => {
    subscriberCount = Math.max(0, subscriberCount - 1)
    detachListenerIfUnused()
  })

  async function openDenvWindow(): Promise<DenvOpenResult> {
    if (openingRef.value) {
      return { ok: statusRef.value.open, ...statusRef.value }
    }
    const api = getDenvApi()
    if (!api || typeof api.open !== 'function') {
      notify.info({
        title: t('sidebar.openDenv'),
        message: t('sidebar.denvDesktopOnly'),
      })
      return {
        ok: false,
        ...INITIAL_STATUS,
        reason: 'desktop_only',
      }
    }

    openingRef.value = true
    try {
      const result = await api.open()
      applyStatus(result)
      if (!result.ok) {
        const message = result.reason === 'bundle_not_installed'
          ? t('sidebar.denvBundleNotInstalled')
          : t('sidebar.denvUnavailable')
        notify.info({
          title: t('sidebar.openDenv'),
          message,
        })
      }
      return result
    } catch {
      notify.info({
        title: t('sidebar.openDenv'),
        message: t('sidebar.denvUnavailable'),
      })
      return {
        ok: false,
        ...statusRef.value,
        reason: 'load_failed',
      }
    } finally {
      openingRef.value = false
    }
  }

  return {
    denvStatus: readonly(statusRef),
    denvOpening: readonly(openingRef),
    openDenvWindow,
  }
}

export function __resetDenvWindowForTests(): void {
  unsubscribeIpc?.()
  unsubscribeIpc = null
  subscriberCount = 0
  hydrated = false
  openingRef.value = false
  statusRef.value = { ...INITIAL_STATUS }
}
