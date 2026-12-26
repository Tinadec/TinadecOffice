/** Peer policy is a public authorization contract, independent of socket plumbing. */
import { describe, expect, test } from 'bun:test';
import {
  buildSanitizedPeerCoreHeaders,
  evaluatePeerPolicy,
  filterPeerCollectionResponse,
  isCompanionSseBlockAllowed,
  type PeerAccessPolicy,
  type PeerControllerContext,
} from '../../src/peers/peerPolicyGuard.js';

describe('Peer policy and header boundary', () => {
  test('5. PeerPolicyGuard role matrix, selected workspace whitelist, sync_all_sessions=0, and forged header stripping', () => {
    const makeCtx = (overrides: Partial<PeerAccessPolicy>): PeerControllerContext => ({
      controllerDeviceId: 'ctrl-1',
      displayName: 'Dev Laptop',
      clientFingerprint: 'a'.repeat(64),
      policy: {
        controller_device_id: 'ctrl-1',
        role: 'operator',
        workspace_mode: 'all',
        workspace_ids: [],
        allow_non_workspace_sessions: 1,
        sync_all_sessions: 1,
        allow_agent_delegation: 0,
        allow_provider_proxy: 0,
        revision: 'rev-1',
        ...overrides,
      },
    });

    const ownerCtx = makeCtx({ role: 'owner' });
    const operatorCtx = makeCtx({ role: 'operator' });
    const observerCtx = makeCtx({ role: 'observer' });

    // 5A: Even `owner` is strictly forbidden from accessing host security & peer admin endpoints!
    const forbiddenPaths = [
      '/api/v1/peers/inbound',
      '/api/v1/peers/pairing-code',
      '/api/v1/peers/grants',
      '/api/v1/peers/grants/ctrl-1/policy',
      '/api/v1/peers/devices',
      '/api/v1/peers/devices/pair',
      '/api/v1/peers/internal/local-tls-material',
      '/api/v1/web-auth/settings',
      '/api/v1/host-challenge',
      '/api/v1/mcp/tinadec',
      '/api/v1/peers/other-dev/proxy/api/v1/projects',
    ];
    for (const path of forbiddenPaths) {
      const res = evaluatePeerPolicy({ kind: 'http', method: 'GET', path, controller: ownerCtx });
      expect(res).toMatchObject({ allowed: false, status: 403, code: 'policy_denied' });
    }

    // 5B: `observer` allowed reads vs forbidden writes/approvals/terminals
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/projects', controller: observerCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/sessions/s1/messages', controller: observerCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/events', query: 'session_id=s1', controller: observerCtx }).allowed).toBe(true);
    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'POST',
        path: '/api/v1/tools/git_worktree_manager/execute',
        bodyJson: { arguments: { action: 'status' } },
        controller: observerCtx,
      }).allowed,
    ).toBe(true);

    const observerBlocked: Array<{ kind: 'http' | 'ws'; method: string; path: string; bodyJson?: Record<string, unknown> }> = [
      { kind: 'http', method: 'POST', path: '/api/v1/sessions' },
      { kind: 'http', method: 'POST', path: '/api/v1/sessions/s1/messages' },
      { kind: 'http', method: 'POST', path: '/api/v1/sessions/s1/interactions' },
      { kind: 'http', method: 'POST', path: '/api/v1/runs/r1/control' },
      { kind: 'http', method: 'POST', path: '/api/v1/approvals/a1/decision' },
      { kind: 'http', method: 'POST', path: '/api/v1/approvals/batch-decision' },
      { kind: 'http', method: 'POST', path: '/api/v1/tools/write_file/execute', bodyJson: {} },
      { kind: 'http', method: 'POST', path: '/api/v1/tools/git_commit/execute', bodyJson: {} },
      { kind: 'ws', method: 'GET', path: '/ws/terminal' },
      { kind: 'ws', method: 'GET', path: '/ws/spatial-board' },
    ];
    for (const item of observerBlocked) {
      const res = evaluatePeerPolicy({ ...item, controller: observerCtx });
      expect(res).toMatchObject({ allowed: false, status: 403, code: 'policy_denied' });
    }

    // 5C: `operator` vs `owner` capabilities
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/sessions/s1/messages', controller: operatorCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/approvals/a1/decision', controller: operatorCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'ws', method: 'GET', path: '/ws/terminal', controller: operatorCtx }).allowed).toBe(false);
    expect(evaluatePeerPolicy({
      kind: 'ws',
      method: 'GET',
      path: '/ws/spatial-board',
      controller: operatorCtx,
      sessionMeta: { sessionId: 's1', projectId: 'proj-alpha', initiatorDeviceId: 'ctrl-1' },
    }).allowed).toBe(true);
    expect(evaluatePeerPolicy({
      kind: 'ws',
      method: 'GET',
      path: '/ws/spatial-board',
      controller: operatorCtx,
    }).allowed).toBe(false);

    const ownerOnlyChecks: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/v1/fs/browse' },
      { method: 'GET', path: '/api/v1/filesystem/roots' },
      { method: 'POST', path: '/api/v1/projects' },
      { method: 'DELETE', path: '/api/v1/projects/proj-alpha' },
      { method: 'POST', path: '/api/v1/storage/scopes/open' },
      { method: 'DELETE', path: '/api/v1/storage/scopes/scope-1' },
      { method: 'PUT', path: '/api/v1/preferences' },
      { method: 'PATCH', path: '/api/v1/preferences' },
    ];
    for (const check of ownerOnlyChecks) {
      expect(evaluatePeerPolicy({ kind: 'http', ...check, controller: operatorCtx })).toMatchObject({
        allowed: false,
        status: 403,
        code: 'policy_denied',
      });
      expect(evaluatePeerPolicy({ kind: 'http', ...check, controller: ownerCtx }).allowed).toBe(true);
    }

    // 5D: `workspace_mode === 'selected'` & `sync_all_sessions === 0`
    const scopedOperator = makeCtx({
      role: 'operator',
      workspace_mode: 'selected',
      workspace_ids_json: JSON.stringify(['proj-alpha']),
      sync_all_sessions: 0,
    });
    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'GET',
        path: '/api/v1/projects/proj-secret/overview',
        controller: scopedOperator,
      }),
    ).toMatchObject({ allowed: false, status: 403, code: 'policy_denied' });

    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'GET',
        path: '/api/v1/sessions/sess-secret/messages',
        controller: scopedOperator,
        sessionMeta: { sessionId: 'sess-secret', projectId: 'proj-secret', initiatorDeviceId: 'ctrl-1' },
      }),
    ).toMatchObject({ allowed: false, status: 403, code: 'policy_denied' });

    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'GET',
        path: '/api/v1/sessions/sess-local/messages',
        controller: scopedOperator,
        sessionMeta: { sessionId: 'sess-local', projectId: 'proj-alpha', initiatorDeviceId: 'local' },
      }),
    ).toMatchObject({ allowed: false, status: 403, code: 'policy_denied' });

    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'GET',
        path: '/api/v1/sessions/sess-mine/messages',
        controller: scopedOperator,
        sessionMeta: { sessionId: 'sess-mine', projectId: 'proj-alpha', initiatorDeviceId: 'ctrl-1' },
      }).allowed,
    ).toBe(true);

    // 5E: Strip forged privileged headers and inject authentic audit headers + Worker host token
    const sanitized = buildSanitizedPeerCoreHeaders(
      {
        'X-Tinadec-Host-Control': 'FORGED_ATTACKER_TOKEN',
        'X-Tinadec-Peer-Role': 'owner',
        'X-Tinadec-Peer-Controller-Id': 'spoofed-id',
        Cookie: 'tinadec_session=stolen',
        'X-Tinadec-Storage-Id': 'scope-alpha',
        'Last-Event-ID': '42',
      },
      operatorCtx,
      'WORKER_OWN_TRUSTED_HOST_TOKEN',
    );
    expect(sanitized['x-tinadec-host-control']).toBe('WORKER_OWN_TRUSTED_HOST_TOKEN');
    expect(sanitized['x-tinadec-peer-controller-id']).toBe('ctrl-1');
    expect(sanitized['x-tinadec-peer-controller-name']).toBe('Dev Laptop');
    expect(sanitized['x-tinadec-peer-role']).toBe('operator');
    expect(sanitized['x-tinadec-storage-id']).toBe('scope-alpha');
    expect(sanitized['last-event-id']).toBe('42');
    expect(sanitized.cookie).toBeUndefined();
  });

  test('6. PeerPolicyGuard enforces companion_mode (none / selected / all), owner-only companion settings, collection filtering, and SSE filtering', () => {
    const makeCtx = (overrides: Partial<PeerAccessPolicy>): PeerControllerContext => ({
      controllerDeviceId: 'mobile-1',
      displayName: 'Phone',
      clientFingerprint: 'b'.repeat(64),
      policy: {
        controller_device_id: 'mobile-1',
        role: 'operator',
        workspace_mode: 'all',
        companion_mode: 'all',
        companion_ids: [],
        revision: 'rev-2',
        ...overrides,
      },
    });

    const allCtx = makeCtx({ role: 'operator', companion_mode: 'all' });
    const observerCtx = makeCtx({ role: 'observer', companion_mode: 'all' });
    const ownerCtx = makeCtx({ role: 'owner', companion_mode: 'all' });
    const noneCtx = makeCtx({ role: 'owner', companion_mode: 'none' });
    const selectedCtx = makeCtx({
      role: 'operator',
      companion_mode: 'selected',
      companion_ids: ['cmp_1'],
    });

    // Global companion settings & Cubism SDK mutations require owner
    expect(evaluatePeerPolicy({ kind: 'http', method: 'PATCH', path: '/api/v1/companion-settings', controller: allCtx })).toMatchObject({
      allowed: false,
      status: 403,
      code: 'policy_denied',
    });
    expect(evaluatePeerPolicy({ kind: 'http', method: 'PATCH', path: '/api/v1/companion-settings', controller: ownerCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/companion-avatars/sdk/import', controller: allCtx }).allowed).toBe(false);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/companion-avatars/sdk/import', controller: ownerCtx }).allowed).toBe(true);

    // Observer can read companions but cannot send messages or approve mandates
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companions', controller: observerCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/companion-conversations/cv_1/messages', controller: observerCtx }).allowed).toBe(false);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/companions/cmp_1/mandates/m_1/decision', controller: observerCtx }).allowed).toBe(false);

    // companion_mode = 'none' blocks even owner from companion routes & avatar image sync
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companions', controller: noneCtx })).toMatchObject({
      allowed: false,
      status: 403,
      code: 'policy_denied',
    });
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companion-avatars/images/av_1', controller: noneCtx }).allowed).toBe(false);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companion-events', controller: noneCtx }).allowed).toBe(false);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/companions/conversations/cv_1/recruitment-events', controller: noneCtx }).allowed).toBe(false);

    // companion_mode = 'selected' allows avatar image sync, cmp_1, blocks cmp_2, creation, and mixed groups
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companion-avatars', controller: selectedCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companion-avatars/images/av_1', controller: selectedCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companions/activity', controller: selectedCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companions/cmp_1', controller: selectedCtx }).allowed).toBe(true);
    expect(evaluatePeerPolicy({ kind: 'http', method: 'GET', path: '/api/v1/companions/cmp_2', controller: selectedCtx })).toMatchObject({
      allowed: false,
      status: 403,
      code: 'policy_denied',
    });
    expect(evaluatePeerPolicy({ kind: 'http', method: 'POST', path: '/api/v1/companions', controller: selectedCtx }).allowed).toBe(false);
    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'POST',
        path: '/api/v1/companion-conversations/cv_1/members',
        bodyJson: { companion_id: 'cmp_2' },
        controller: selectedCtx,
      }).allowed,
    ).toBe(false);
    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'POST',
        path: '/api/v1/companion-conversations/cv_group/messages',
        companionIds: ['cmp_1', 'cmp_2'],
        controller: selectedCtx,
      }).allowed,
    ).toBe(false);
    expect(
      evaluatePeerPolicy({
        kind: 'http',
        method: 'POST',
        path: '/api/v1/companion-conversations/cv_1/messages',
        companionIds: ['cmp_1'],
        controller: selectedCtx,
      }).allowed,
    ).toBe(true);

    // Collection response filtering
    const filteredCompanions = filterPeerCollectionResponse(
      '/api/v1/companions',
      [{ id: 'cmp_1', name: 'A' }, { id: 'cmp_2', name: 'B' }],
      selectedCtx,
    );
    expect(filteredCompanions).toEqual([{ id: 'cmp_1', name: 'A' }]);

    const filteredConvs = filterPeerCollectionResponse(
      '/api/v1/companion-conversations',
      [
        { id: 'cv_ok', members: [{ member_kind: 'user' }, { member_kind: 'companion', companion_id: 'cmp_1' }] },
        { id: 'cv_mix', members: [{ member_kind: 'companion', companion_id: 'cmp_1' }, { member_kind: 'companion', companion_id: 'cmp_2' }] },
      ],
      selectedCtx,
    );
    expect(filteredConvs).toEqual([
      { id: 'cv_ok', members: [{ member_kind: 'user' }, { member_kind: 'companion', companion_id: 'cmp_1' }] },
    ]);

    // SSE event filtering
    expect(
      isCompanionSseBlockAllowed('event: companion.activity\ndata: {"companion_id":"cmp_1","summary":"hi"}', selectedCtx.policy),
    ).toBe(true);
    expect(
      isCompanionSseBlockAllowed('event: companion.activity\ndata: {"companion_id":"cmp_2","summary":"secret"}', selectedCtx.policy),
    ).toBe(false);
    expect(
      isCompanionSseBlockAllowed(': keepalive', selectedCtx.policy),
    ).toBe(true);
    expect(
      isCompanionSseBlockAllowed('event: companion.settings\ndata: {"autonomy_paused":false}', selectedCtx.policy),
    ).toBe(true);
  });
});
