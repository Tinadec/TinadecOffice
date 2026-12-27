// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { resetPeerDevicesStateForTests } from '@/composables/usePeerDevices'
import { resetDenvBindingsStateForTests } from '@/composables/useDenvBindings'
import type { PeerDeviceDto, PeerGrantDto, PeerInboundSettingsDto } from '@/api'
import type { OfficeDenvBindingDto } from '@/lib/companionDenvBridgeApi'
import type { CompanionSummary } from '@/lib/companionApi'

const {
  notifyInfoMock,
  notifySuccessMock,
  notifyErrorMock,
  confirmMock,
  dismissByKeyMock,
  getPeerInboundSettingsMock,
  getPeerPairingCodeMock,
  listPeerDevicesMock,
  listPeerGrantsMock,
  updatePeerGrantPolicyMock,
  listProjectsMock,
  listCompanionsMock,
  listBindingsWithDiagnosticsMock,
  pairDenvMock,
  reconnectDenvMock,
  unbindDenvMock,
} = vi.hoisted(() => ({
  notifyInfoMock: vi.fn(),
  notifySuccessMock: vi.fn(),
  notifyErrorMock: vi.fn(),
  confirmMock: vi.fn(async () => true),
  dismissByKeyMock: vi.fn(),
  getPeerInboundSettingsMock: vi.fn<() => Promise<PeerInboundSettingsDto>>(),
  getPeerPairingCodeMock: vi.fn(),
  listPeerDevicesMock: vi.fn<() => Promise<PeerDeviceDto[]>>(),
  listPeerGrantsMock: vi.fn<() => Promise<PeerGrantDto[]>>(),
  updatePeerGrantPolicyMock: vi.fn(),
  listProjectsMock: vi.fn(),
  listCompanionsMock: vi.fn<() => Promise<CompanionSummary[]>>(),
  listBindingsWithDiagnosticsMock: vi.fn(),
  pairDenvMock: vi.fn(),
  reconnectDenvMock: vi.fn(),
  unbindDenvMock: vi.fn(),
}))

vi.mock('@/composables/useNotifications', () => ({
  useNotifications: () => ({
    notify: {
      info: notifyInfoMock,
      success: notifySuccessMock,
      error: notifyErrorMock,
      warning: vi.fn(),
    },
    confirm: confirmMock,
    dismissByKey: dismissByKeyMock,
  }),
}))

vi.mock('@/lib/hostAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/hostAccess')>()
  return {
    ...actual,
    useHostAccess: () => ({
      ...actual.useHostAccess(),
      canAccessBackend: { value: true },
    }),
  }
})

vi.mock('@/components/ui', () => ({
  UiButton: defineComponent({
    name: 'UiButton',
    props: ['variant', 'size', 'disabled'],
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () => h('button', {
        ...attrs,
        type: (attrs.type as string | undefined) ?? 'button',
        disabled: Boolean(props.disabled),
        onClick: (e: MouseEvent) => emit('click', e),
      }, slots.default?.())
    },
  }),
  UiBadge: defineComponent({
    name: 'UiBadge',
    setup(_, { slots, attrs }) {
      return () => h('span', attrs, slots.default?.())
    },
  }),
  UiInput: defineComponent({
    name: 'UiInput',
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('input', {
        ...attrs,
        value: props.modelValue ?? '',
        disabled: Boolean(props.disabled),
        onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value),
      })
    },
  }),
  UiLabel: defineComponent({
    name: 'UiLabel',
    setup(_, { slots, attrs }) {
      return () => h('label', attrs, slots.default?.())
    },
  }),
  UiSwitch: defineComponent({
    name: 'UiSwitch',
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('input', {
        ...attrs,
        type: 'checkbox',
        checked: Boolean(props.modelValue),
        disabled: Boolean(props.disabled),
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      })
    },
  }),
  UiCheckbox: defineComponent({
    name: 'UiCheckbox',
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('input', {
        ...attrs,
        type: 'checkbox',
        checked: Boolean(props.modelValue),
        disabled: Boolean(props.disabled),
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      })
    },
  }),
  UiSelectField: defineComponent({
    name: 'UiSelectField',
    props: ['modelValue', 'options', 'disabled'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('select', {
        ...attrs,
        value: props.modelValue ?? '',
        disabled: Boolean(props.disabled),
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
      }, ((props.options as Array<{ value: string; label: string }> | undefined) ?? []).map((opt) =>
        h('option', { value: opt.value }, opt.label),
      ))
    },
  }),
}))

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getPeerInboundSettings: () => getPeerInboundSettingsMock(),
      getPeerPairingCode: () => getPeerPairingCodeMock(),
      listPeerDevices: () => listPeerDevicesMock(),
      listPeerGrants: () => listPeerGrantsMock(),
      updatePeerGrantPolicy: (id: string, policy: unknown) => updatePeerGrantPolicyMock(id, policy),
      listProjects: () => listProjectsMock(),
    },
  }
})

vi.mock('@/lib/endpointScope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/endpointScope')>()
  return {
    ...actual,
    endpointScopedApi: () => ({
      listProjects: () => listProjectsMock(),
    }),
  }
})

vi.mock('@/lib/companionApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/companionApi')>()
  return {
    ...actual,
    companionApi: {
      ...actual.companionApi,
      listCompanions: () => listCompanionsMock(),
    },
  }
})

vi.mock('@/lib/companionDenvBridgeApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/companionDenvBridgeApi')>()
  return {
    ...actual,
    companionDenvBridgeApi: {
      ...actual.companionDenvBridgeApi,
      listBindingsWithDiagnostics: () => listBindingsWithDiagnosticsMock(),
      pair: (input: unknown) => pairDenvMock(input),
      reconnectBinding: (id: string) => reconnectDenvMock(id),
      unbindBinding: (id: string) => unbindDenvMock(id),
    },
  }
})

import PeerDevicesSection from './PeerDevicesSection.vue'

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'en',
    messages: { 'zh-CN': zhCN, en },
  })
}

const lanDevice: PeerDeviceDto = {
  device_id: 'peer-lan-1',
  display_name: 'Studio Mac',
  transport: 'lan',
  address: '192.168.1.20:48735',
  remote_device_id: 'remote-lan-1',
  certificate_fingerprint: 'aabbccdd11223344',
  protocol_major: 1,
  protocol_minor: 0,
  paired_at: 1730000000000,
  last_connected_at: 1730000005000,
  connection_desired: true,
  adopt_sessions: true,
  last_state: 'ready',
  last_failure_code: null,
  access_revision: '1',
}

const projectedDenvDevice: PeerDeviceDto = {
  device_id: 'denv:bind-1',
  display_name: 'Main Denv Space',
  transport: 'denv',
  address: 'http://127.0.0.1:8090',
  remote_device_id: 'node-1',
  certificate_fingerprint: 'deadbeefcafebabe',
  protocol_major: 1,
  protocol_minor: 0,
  account_identity: 'http://127.0.0.1:8090',
  organization_id: 'space-main',
  paired_at: 1730000000000,
  last_connected_at: 1730000009000,
  connection_desired: true,
  adopt_sessions: false,
  last_state: 'ready',
  last_failure_code: null,
  access_revision: '2',
  denv_binding_id: 'bind-1',
  denv_space_name: 'Main Denv Space',
  denv_status: 'connected',
  denv_paused: false,
  synced_companion_count: 1,
  total_companion_count: 2,
}

const denvBinding: OfficeDenvBindingDto = {
  id: 'bind-1',
  node_id: 'node-1',
  server_url: 'http://127.0.0.1:8090',
  space_id: 'space-main',
  space_name: 'Main Denv Space',
  status: 'connected',
  paused: false,
  synced_companion_count: 1,
  total_companion_count: 2,
  created_at: '2026-12-06T00:00:00Z',
}

const denvGrant: PeerGrantDto = {
  grant_id: 'grant-denv-1',
  controller_device_id: 'denv:bind-1',
  display_name: 'Main Denv Space',
  transport: 'denv',
  certificate_fingerprint: 'deadbeefcafebabe',
  account_identity: 'http://127.0.0.1:8090',
  organization_id: 'space-main',
  granted_at: 1730000000000,
  last_controlled_at: 1730000009000,
  revoked_at: null,
  policy: {
    controller_device_id: 'denv:bind-1',
    role: 'operator',
    workspace_mode: 'all',
    workspace_ids: [],
    allow_non_workspace_sessions: false,
    sync_all_sessions: false,
    allow_agent_delegation: true,
    allow_provider_proxy: false,
    companion_mode: 'all',
    companion_ids: [],
    revision: '2',
  },
}

const companionsFixture: CompanionSummary[] = [
  {
    id: 'bot-alpha',
    name: 'Alpha',
    tagline: 'Core assistant',
    avatar: 'vector:fox:indigo',
    role: 'autonomous',
    status: 'active',
    autonomy_enabled: true,
    autonomy_paused: false,
    current_activity: 'idle',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  } as CompanionSummary,
  {
    id: 'bot-beta',
    name: 'Beta',
    tagline: 'Reviewer',
    avatar: 'vector:ghost:amber',
    role: 'autonomous',
    status: 'active',
    autonomy_enabled: false,
    autonomy_paused: false,
    current_activity: 'idle',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  } as CompanionSummary,
]

let wrappers: VueWrapper[] = []

beforeEach(() => {
  resetPeerDevicesStateForTests()
  resetDenvBindingsStateForTests()
  notifyInfoMock.mockClear()
  notifySuccessMock.mockClear()
  notifyErrorMock.mockClear()
  confirmMock.mockClear()
  dismissByKeyMock.mockClear()

  getPeerInboundSettingsMock.mockResolvedValue({
    enabled: true,
    listening: true,
    display_name: 'Office-Host',
    listen_port: 48735,
    configured_port: 48735,
    port_conflict: false,
    local_device_id: 'local-1',
    local_fingerprint: '11223344aabbccdd',
    reachable_addresses: ['192.168.1.10:48735'],
    firewall_hint: null,
  })
  getPeerPairingCodeMock.mockResolvedValue({ active: false, pairing_code: null })
  listPeerDevicesMock.mockResolvedValue([lanDevice, projectedDenvDevice])
  listPeerGrantsMock.mockResolvedValue([denvGrant])
  updatePeerGrantPolicyMock.mockImplementation(async (_id: string, policy: Record<string, unknown>) => ({
    ...denvGrant,
    policy: { ...denvGrant.policy, ...policy, revision: '3' },
  }))
  listProjectsMock.mockResolvedValue([{ id: 'proj-1', name: 'Workspace One', path: 'c:/repo/one' }])
  listCompanionsMock.mockResolvedValue(companionsFixture)
  listBindingsWithDiagnosticsMock.mockResolvedValue({
    items: [denvBinding],
    storeCorrupt: false,
    storeError: null,
  })
  pairDenvMock.mockResolvedValue({
    ...denvBinding,
    id: 'bind-2',
    node_id: 'node-2',
    space_name: 'Design Space',
    server_url: 'http://127.0.0.1:8091',
  })
  reconnectDenvMock.mockResolvedValue(denvBinding)
  unbindDenvMock.mockResolvedValue({ ok: true, binding_id: 'bind-1' })
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetPeerDevicesStateForTests()
  resetDenvBindingsStateForTests()
  vi.restoreAllMocks()
})

describe('PeerDevicesSection unified Interconnect & Collaboration Network', () => {
  it('renders LAN devices and deduplicated Denv channels together, supports Denv pairing with auto-parse, and launches client/web via openDenvTarget', async () => {
    const openDenvTarget = vi.fn(async (payload: DenvExternalTargetRequest): Promise<DenvExternalTargetResult> => ({
      ok: true,
      openedMode: payload.mode === 'client' ? 'web_fallback' : 'web',
      targetUrl: payload.serverUrl,
      ...(payload.mode === 'client' ? { fallbackReason: 'scheme_handler_unavailable' } : {}),
    }))
    ;(window as unknown as { tinadec?: Record<string, unknown> }).tinadec = { openDenvTarget }

    const wrapper = mount(PeerDevicesSection, {
      global: {
        plugins: [makeI18n()],
        stubs: {
          PeerDeviceBadge: true,
          PeerPairingModal: true,
          PeerMountWorkspaceModal: true,
          InfoTip: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // Both LAN device and deduplicated Denv channel appear in the unified list
    expect(wrapper.find('[data-testid="peer-device-card-peer-lan-1"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="peer-denv-channel-card-"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="peer-denv-status-bind-1"]').text()).toContain('已连接')
    expect(wrapper.get('[data-testid="peer-denv-transport-badge-bind-1"]').text()).toContain('Denv')

    // External client launch + web fallback notice
    await wrapper.get('[data-testid="peer-denv-open-client-bind-1"]').trigger('click')
    await flushPromises()
    expect(openDenvTarget).toHaveBeenCalledWith({
      mode: 'client',
      serverUrl: 'http://127.0.0.1:8090',
      spaceId: 'space-main',
    })
    expect(notifyInfoMock).toHaveBeenCalledWith({
      title: '打开 Denv 客户端',
      message: '未检测到本地 Denv 客户端，已改为在浏览器打开。',
    })

    // External browser web launch
    await wrapper.get('[data-testid="peer-denv-open-web-bind-1"]').trigger('click')
    await flushPromises()
    expect(openDenvTarget).toHaveBeenCalledWith({
      mode: 'web',
      serverUrl: 'http://127.0.0.1:8090',
      spaceId: 'space-main',
    })

    // Switch unified pairing panel to Denv tab & paste a JSON pairing bundle
    await wrapper.get('[data-testid="peer-pair-tab-denv"]').trigger('click')
    const codeInput = wrapper.get('[data-testid="peer-denv-code"]')
    await codeInput.setValue(JSON.stringify({ server_url: 'http://127.0.0.1:8091', code: 'TND-123456' }))
    await wrapper.get('[data-testid="peer-denv-pair-form"]').trigger('submit')
    await flushPromises()

    expect(pairDenvMock).toHaveBeenCalledWith({
      server_url: 'http://127.0.0.1:8091',
      code: 'TND-123456',
      node_name: null,
    })
  })

  it('edits and saves unified Companion Sync Scope (companion_mode + companion_ids) on grant policy cards', async () => {
    const wrapper = mount(PeerDevicesSection, {
      global: {
        plugins: [makeI18n()],
        stubs: {
          PeerDeviceBadge: true,
          PeerPairingModal: true,
          PeerMountWorkspaceModal: true,
          InfoTip: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // Select 'selected' companion mode
    const companionSelect = wrapper.get('[data-testid="peer-grant-companion-mode-denv:bind-1"]')
    await companionSelect.setValue('selected')
    await flushPromises()

    expect(wrapper.find('[data-testid="peer-grant-companion-whitelist-denv:bind-1"]').exists()).toBe(true)

    // Check bot-alpha
    const alphaCheck = wrapper.get('[data-testid="peer-grant-companion-check-denv:bind-1-bot-alpha"]')
    await alphaCheck.setValue(true)
    await flushPromises()

    // Save grant policy
    await wrapper.get('[data-testid="peer-save-grant-policy-btn"]').trigger('click')
    await flushPromises()

    expect(updatePeerGrantPolicyMock).toHaveBeenCalledWith(
      'denv:bind-1',
      expect.objectContaining({
        role: 'operator',
        workspace_mode: 'all',
        allow_agent_delegation: true,
        allow_provider_proxy: false,
        companion_mode: 'selected',
        companion_ids: ['bot-alpha'],
      }),
    )
  })

  it('renders mobile tinadec://pair QR card and switches official/custom/off relay fallback', async () => {
    window.localStorage.removeItem('tinadec.peer.mobileRelayPref.v1')
    const writeTextMock = vi.fn<(text: string) => Promise<void>>(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    })

    const validFp = 'ab'.repeat(32)
    getPeerInboundSettingsMock.mockResolvedValue({
      enabled: true,
      local_device_id: 'desk-local-1',
      display_name: 'Studio Desktop',
      listen_port: 48735,
      configured_port: 48735,
      local_fingerprint: validFp,
      reachable_addresses: ['192.168.1.50:48735'],
      firewall_hint: null,
    })
    getPeerPairingCodeMock.mockResolvedValue({
      active: true,
      pairing_code: '654321',
      expires_at: new Date(Date.now() + 240_000).toISOString(),
      remaining_attempts: 5,
    })

    const wrapper = mount(PeerDevicesSection, {
      global: {
        plugins: [makeI18n()],
        stubs: {
          PeerDeviceBadge: true,
          PeerPairingModal: true,
          PeerMountWorkspaceModal: true,
          InfoTip: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // QR card and SVG rendered with Official Relay by default
    expect(wrapper.find('[data-testid="peer-mobile-pair-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="peer-mobile-qr"] svg path').attributes('d')).toBeTruthy()

    await wrapper.get('[data-testid="peer-copy-mobile-uri-btn"]').trigger('click')
    await flushPromises()
    expect(writeTextMock).toHaveBeenLastCalledWith(
      expect.stringContaining('tinadec://pair?'),
    )
    const officialCopied = String(writeTextMock.mock.calls.at(-1)?.[0] ?? '')
    expect(new URL(officialCopied).searchParams.get('relay')).toBe('relay+https://relay.lincube.top')
    expect(new URL(officialCopied).searchParams.get('fp')).toBe(validFp)

    // Switch to Custom Relay
    await wrapper.get('[data-testid="peer-mobile-relay-custom"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="peer-mobile-relay-custom-input"]').setValue('relay+https://relay.custom.dev')
    await flushPromises()
    await wrapper.get('[data-testid="peer-copy-mobile-uri-btn"]').trigger('click')
    await flushPromises()
    const customCopied = String(writeTextMock.mock.calls.at(-1)?.[0] ?? '')
    expect(new URL(customCopied).searchParams.get('relay')).toBe('relay+https://relay.custom.dev')

    // Switch to LAN/P2P only (relay off)
    await wrapper.get('[data-testid="peer-mobile-relay-off"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="peer-copy-mobile-uri-btn"]').trigger('click')
    await flushPromises()
    const lanOnlyCopied = String(writeTextMock.mock.calls.at(-1)?.[0] ?? '')
    expect(new URL(lanOnlyCopied).searchParams.get('relay')).toBeNull()
  })
})
