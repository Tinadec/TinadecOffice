// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import SpatialPresenceLayer from '@/components/spatial/SpatialPresenceLayer.vue'
import SpatialStickyNode from '@/components/spatial/SpatialStickyNode.vue'
import DenvUnifiedNodeStatusCard from '@/components/peers/DenvUnifiedNodeStatusCard.vue'
import { useSpatialBoardSync } from '@/composables/useSpatialBoardSync'
import { companionDenvBridgeApi } from '@/lib/companionDenvBridgeApi'
import { setHostAccessStatus } from '@/lib/hostAccess'

function makeI18n(locale: 'en' | 'zh-CN' = 'en') {
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
}

let mountedWrappers: VueWrapper[] = []
function track<T extends VueWrapper>(wrapper: T): T {
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  setHostAccessStatus({ state: 'ready', managed: true })
})

afterEach(() => {
  for (const w of mountedWrappers) {
    w.unmount()
  }
  mountedWrappers = []
  vi.restoreAllMocks()
})

describe('Spatial Canvas boardId, human drag locks, AI proposals, and Denv publish', () => {
  it('supports first-class boardId, proposal accept/dismiss, and publishToDenvChannel', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/v1/spatial-boards/brd_proj_42/publish')) {
        expect(init?.method).toBe('POST')
        return new Response(JSON.stringify({ ok: true, remote_board_id: 'denv_brd_42' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ seq: 1, objects: {}, comments: [], collaborators: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const board = useSpatialBoardSync({
      sessionKey: 'draft:proj-42',
      boardId: 'brd_proj_42',
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: undefined,
    })

    expect(board.effectiveBoardId.value).toBe('brd_proj_42')

    const proposal = board.createSticky({
      x: 120,
      y: 80,
      text: 'AI suggested grouping',
      authorKind: 'ai',
      authorName: 'Planner AI',
    })
    board.updateObjectProps(proposal.id, { proposal: true, proposal_layer: true, proposal_status: 'pending' })
    expect(board.pendingProposals.value.map((p) => p.id)).toContain(proposal.id)

    board.acceptProposal(proposal.id)
    expect(board.pendingProposals.value.map((p) => p.id)).not.toContain(proposal.id)
    expect(board.objectsById.value[proposal.id]?.props.proposal_status).toBe('accepted')

    const second = board.createSticky({ x: 300, y: 100, text: 'Dismiss me', authorKind: 'ai' })
    board.updateObjectProps(second.id, { proposal: true, proposal_status: 'pending' })
    expect(board.pendingProposals.value.map((p) => p.id)).toContain(second.id)
    board.dismissProposal(second.id)
    expect(board.objectsById.value[second.id]).toBeUndefined()

    const pub = await board.publishToDenvChannel({ bindingId: 'bind-1', channelId: 'ch-dev', title: 'Alpha Board' })
    expect(pub.ok).toBe(true)
    expect(pub.remoteBoardId).toBe('denv_brd_42')

    board.dispose()
  })

  it('renders human drag lock badges in SpatialPresenceLayer for remotely dragged objects', () => {
    const wrapper = track(mount(SpatialPresenceLayer, {
      props: {
        localClientId: 'client-me',
        viewport: { x: 0, y: 0, zoom: 1 },
        objectRects: {
          'sticky-1': { x: 100, y: 120, width: 220, height: 180 },
        },
        collaborators: [
          {
            clientId: 'client-alice',
            displayName: 'Alice',
            color: '#10b981',
            role: 'human',
            draggingObjectIds: ['sticky-1'],
          },
        ],
      },
      global: { plugins: [makeI18n('en')] },
    }))

    expect(wrapper.find('[data-testid="spatial-human-lock-frame"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="spatial-human-lock-badge"]').text()).toContain('Locked by Alice')
  })

  it('renders animated AI pixel-pet collaborator badge on AI canvas cursors', () => {
    const wrapper = track(mount(SpatialPresenceLayer, {
      props: {
        localClientId: 'client-me',
        viewport: { x: 0, y: 0, zoom: 1 },
        collaborators: [
          {
            clientId: 'ai:pet-proposal:sticky-1',
            displayName: 'Session Partner',
            color: '#6366f1',
            role: 'ai',
            isPetPartner: true,
            status: 'working',
            thought: 'Drafted a canvas proposal for review',
            cursor: { x: 260, y: 120 },
          },
        ],
      },
      global: { plugins: [makeI18n('en')] },
    }))

    expect(wrapper.find('[data-testid="spatial-ai-pet-cursor"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="spatial-ai-cursor-pill"]').text()).toContain('Session Partner')
  })

  it('renders AI polite proposal badge with Accept / Dismiss buttons on SpatialStickyNode', async () => {
    const wrapper = track(mount(SpatialStickyNode, {
      props: {
        id: 'sticky-ai-1',
        data: {
          text: 'Cluster auth tasks here',
          tone: 'lavender',
          authorKind: 'ai',
          authorName: 'Architect',
          proposal: true,
          proposal_status: 'pending',
        },
      },
      global: {
        plugins: [makeI18n('en')],
        stubs: { Handle: true, NodeResizer: true },
      },
    }))

    expect(wrapper.find('[data-testid="spatial-ai-proposal-badge"]').exists()).toBe(true)
    await wrapper.get('[data-testid="spatial-proposal-accept-btn"]').trigger('click')
    expect(wrapper.emitted('accept-proposal')?.[0]).toEqual(['sticky-ai-1'])

    await wrapper.get('[data-testid="spatial-proposal-dismiss-btn"]').trigger('click')
    expect(wrapper.emitted('dismiss-proposal')?.[0]).toEqual(['sticky-ai-1'])
  })
})

describe('DenvUnifiedNodeStatusCard (External Agent CLIs & Unified Node status)', () => {
  it('displays node ring, provider proxy, and detected external Agent CLIs with re-probe support', async () => {
    vi.spyOn(companionDenvBridgeApi, 'getUnifiedNodeCatalog').mockResolvedValue({
      ring: 'office',
      provider_proxy_enabled: true,
      workspaces_count: 3,
      modes_count: 9,
      companions_count: 2,
      external_agents: [],
    })
    vi.spyOn(companionDenvBridgeApi, 'listExternalAgents').mockResolvedValue([
      {
        agent_id: 'claude_code',
        display_name: 'Claude Code',
        adapter_kind: 'cli_stdio',
        version: '1.2.0',
        available: true,
        capabilities: ['code', 'steer'],
      },
      {
        agent_id: 'codex',
        display_name: 'OpenAI Codex CLI',
        adapter_kind: 'acp',
        version: '0.4.1',
        available: false,
        capabilities: [],
      },
    ])
    const probeSpy = vi.spyOn(companionDenvBridgeApi, 'probeExternalAgents').mockResolvedValue([
      {
        agent_id: 'claude_code',
        display_name: 'Claude Code',
        adapter_kind: 'cli_stdio',
        version: '1.2.0',
        available: true,
        capabilities: ['code', 'steer'],
      },
    ])

    const wrapper = track(mount(DenvUnifiedNodeStatusCard, {
      global: { plugins: [makeI18n('en')] },
    }))
    await flushPromises()

    expect(wrapper.get('[data-testid="denv-node-ring"]').text()).toBe('office')
    expect(wrapper.get('[data-testid="denv-provider-proxy-status"]').text()).toBe('Enabled')
    expect(wrapper.findAll('[data-testid="denv-external-agent-row"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Claude Code')
    expect(wrapper.text()).toContain('OpenAI Codex CLI')

    await wrapper.get('[data-testid="denv-probe-external-agents-btn"]').trigger('click')
    await flushPromises()
    expect(probeSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[data-testid="denv-external-agent-row"]')).toHaveLength(1)
  })
})
