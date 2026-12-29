<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Plus, QrCode, RefreshCw, Trash2, X } from '@lucide/vue'
import { UiBadge, UiButton, UiSwitch } from '@/components/ui'
import {
  externalImApi,
  type ExternalImConnectionDto,
  type ExternalImPairingRequestDto,
  type ExternalImPlatformDescriptor,
} from '@/lib/externalImApi'
import type { CompanionSummary } from '@/lib/companionApi'

const props = withDefaults(defineProps<{
  companions?: readonly CompanionSummary[]
}>(), {
  companions: () => [],
})

const { locale } = useI18n()
const isZh = computed(() => String(locale.value).toLowerCase().startsWith('zh'))

const platforms = ref<ExternalImPlatformDescriptor[]>([])
const connections = ref<ExternalImConnectionDto[]>([])
const pairings = ref<ExternalImPairingRequestDto[]>([])
const loading = ref(false)
const error = ref('')
const activePlatformId = ref<string | null>(null)
const qrContent = ref('')
const qrStatus = ref('')
const qrLoginId = ref('')
let qrTimer: ReturnType<typeof setInterval> | null = null

const form = reactive({
  displayName: '',
  targetKind: 'companion' as 'companion' | 'companion_group' | 'work_session',
  targetId: '',
  requirePairing: true,
  webhookUrl: '',
  secrets: {} as Record<string, string>,
})

const activePlatform = computed(() =>
  platforms.value.find((p) => p.id === activePlatformId.value) ?? null,
)

async function loadAll() {
  loading.value = true
  error.value = ''
  try {
    const [p, c, pr] = await Promise.all([
      externalImApi.listPlatforms(),
      externalImApi.listConnections(),
      externalImApi.listPairingRequests('pending'),
    ])
    platforms.value = p
    connections.value = c
    pairings.value = pr
    if (!form.targetId && props.companions.length > 0) {
      form.targetId = props.companions[0].id
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

function openConfigure(platform: ExternalImPlatformDescriptor) {
  stopQrPoll()
  activePlatformId.value = activePlatformId.value === platform.id ? null : platform.id
  form.displayName = platform.display_name
  form.webhookUrl = ''
  form.secrets = {}
  qrContent.value = ''
  qrStatus.value = ''
}

async function saveConnection() {
  const plat = activePlatform.value
  if (!plat) return
  error.value = ''
  try {
    const settings: Record<string, string> = {}
    if (form.webhookUrl.trim()) settings.webhook_url = form.webhookUrl.trim()
    await externalImApi.createConnection({
      platform: plat.id,
      display_name: form.displayName.trim() || plat.display_name,
      enabled: true,
      target_kind: form.targetKind,
      target_id: form.targetId.trim(),
      require_pairing: form.requirePairing,
      settings,
      secrets: { ...form.secrets },
    })
    activePlatformId.value = null
    await loadAll()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function startWeixinQr() {
  stopQrPoll()
  error.value = ''
  qrStatus.value = isZh.value ? '正在获取微信二维码...' : 'Fetching QR code...'
  try {
    const started = await externalImApi.startWeixinQr()
    qrLoginId.value = started.login_id
    qrContent.value = started.qr_content
    qrStatus.value = isZh.value ? '请使用个人微信扫码确认（仅限本机直连）' : 'Scan with WeChat (local-only direct)'
    qrTimer = setInterval(async () => {
      try {
        const st = await externalImApi.pollWeixinQr(qrLoginId.value, form.targetKind, form.targetId)
        if (st.status === 'scanned') {
          qrStatus.value = isZh.value ? '已扫码，请在手机上确认' : 'Scanned, confirm on phone'
        } else if (st.status === 'done') {
          stopQrPoll()
          qrStatus.value = isZh.value ? '微信登录成功，已启动本机直连' : 'WeChat connected'
          activePlatformId.value = null
          await loadAll()
        } else if (st.status === 'expired') {
          stopQrPoll()
          qrStatus.value = st.error || (isZh.value ? '二维码已过期，请重新获取' : 'QR expired')
        }
      } catch (pollErr) {
        stopQrPoll()
        qrStatus.value = pollErr instanceof Error ? pollErr.message : String(pollErr)
      }
    }, 2000)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    qrStatus.value = ''
  }
}

function stopQrPoll() {
  if (qrTimer) {
    clearInterval(qrTimer)
    qrTimer = null
  }
}

async function decidePairing(id: string, decision: 'approve' | 'reject') {
  try {
    await externalImApi.decidePairing(id, decision)
    await loadAll()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function removeConnection(id: string) {
  try {
    await externalImApi.deleteConnection(id)
    await loadAll()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function reconnect(id: string) {
  try {
    await externalImApi.reconnectConnection(id)
    await loadAll()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

onMounted(() => {
  void loadAll()
})
onBeforeUnmount(() => stopQrPoll())
</script>

<template>
  <div class="extim-panel" data-testid="external-im-bots-panel">
    <div class="extim-head">
      <div>
        <h3>{{ isZh ? '外部 IM Bot（本机直连，零账号可用）' : 'External IM Bots (Local Direct)' }}</h3>
        <p class="extim-muted">
          {{
            isZh
              ? '全部走本机出站长连接或长轮询，无需公网域名，也无需强制登录账号。可绑定到伙伴、伙伴群或项目工作会话。'
              : 'Runs strictly over local outbound long-connections/polling. Zero account or domain required.'
          }}
        </p>
      </div>
      <UiButton variant="ghost" size="icon" :disabled="loading" @click="loadAll">
        <RefreshCw :size="14" :class="{ 'animate-spin': loading }" />
      </UiButton>
    </div>

    <div class="extim-notice" role="note" data-testid="external-im-boundary-notice">
      <strong>{{ isZh ? '使用定位提示：' : 'Scope & Avoiding Duplicates:' }}</strong>
      <span>
        {{
          isZh
            ? '此处为本机直连（含个人微信 iLink 扫码，凭据仅存本机、不经云端）。若需要团队多人 @伙伴、审批卡、24h 离线队列与统一 Denv 历史/深链，请改用 Denv 服务端的「外部 IM 应用」。同一 Bot Token 请勿同时填入两边，以免长连接抢消息或双倍回复。'
            : 'Connections here run locally on this PC (WeChat iLink stays strictly local). For team @companion, approvals, 24h offline queue, and unified Denv history/deep links, use Denv Server Connectors instead. Do NOT enter the same Bot Token in both places.'
        }}
      </span>
    </div>

    <p v-if="error" role="alert" class="extim-error">{{ error }}</p>

    <section v-if="pairings.length > 0" class="extim-card" data-testid="external-im-pairing-queue">
      <h4>{{ isZh ? '待审批配对码' : 'Pending Pairing Approvals' }}</h4>
      <div v-for="req in pairings" :key="req.id" class="extim-row">
        <div>
          <strong>{{ req.external_display_name }}</strong>
          <span class="extim-muted"> ({{ req.platform }}) · {{ req.pairing_code }}</span>
        </div>
        <div class="extim-actions">
          <UiButton size="sm" @click="decidePairing(req.id, 'approve')">
            <Check :size="13" />
            <span>{{ isZh ? '批准' : 'Approve' }}</span>
          </UiButton>
          <UiButton variant="outline" size="sm" @click="decidePairing(req.id, 'reject')">
            <X :size="13" />
            <span>{{ isZh ? '拒绝' : 'Reject' }}</span>
          </UiButton>
        </div>
      </div>
    </section>

    <section class="extim-grid">
      <article v-for="p in platforms" :key="p.id" class="extim-card" :data-testid="`extim-platform-${p.id}`">
        <div class="extim-row">
          <strong>{{ p.display_name }}</strong>
          <UiBadge variant="secondary">{{ p.transport_mode }}</UiBadge>
        </div>
        <p class="extim-muted">{{ p.description }}</p>
        <div class="extim-actions">
          <UiButton size="sm" variant="outline" @click="openConfigure(p)">
            <component :is="p.supports_qr_login ? QrCode : Plus" :size="13" />
            <span>{{ p.supports_qr_login ? (isZh ? '扫码接入' : 'QR Login') : (isZh ? '配置接入' : 'Configure') }}</span>
          </UiButton>
        </div>

        <div v-if="activePlatformId === p.id" class="extim-form">
          <div class="extim-target-row">
            <UiButton
              size="sm"
              :variant="form.targetKind === 'companion' ? 'default' : 'outline'"
              @click="form.targetKind = 'companion'"
            >
              {{ isZh ? '绑定伙伴' : 'Companion' }}
            </UiButton>
            <UiButton
              size="sm"
              :variant="form.targetKind === 'companion_group' ? 'default' : 'outline'"
              @click="form.targetKind = 'companion_group'"
            >
              {{ isZh ? '绑定伙伴群' : 'Group' }}
            </UiButton>
            <UiButton
              size="sm"
              :variant="form.targetKind === 'work_session' ? 'default' : 'outline'"
              @click="form.targetKind = 'work_session'"
            >
              {{ isZh ? '直连工作会话' : 'Work Session' }}
            </UiButton>
          </div>
          <input
            v-model="form.targetId"
            class="extim-input"
            :placeholder="form.targetKind === 'work_session' ? (isZh ? '输入工作会话 ID' : 'Session ID') : (isZh ? '输入伙伴或群 ID' : 'Companion / Group ID')"
          />

          <template v-if="p.supports_qr_login">
            <UiButton size="sm" @click="startWeixinQr">
              <QrCode :size="13" />
              <span>{{ isZh ? '生成微信登录二维码' : 'Generate WeChat QR' }}</span>
            </UiButton>
            <p v-if="qrStatus" class="extim-muted">{{ qrStatus }}</p>
            <code v-if="qrContent" class="extim-qr-text">{{ qrContent }}</code>
          </template>
          <template v-else>
            <input
              v-model="form.displayName"
              class="extim-input"
              :placeholder="isZh ? '连接备注名称' : 'Display name'"
            />
            <input
              v-for="field in p.required_secret_fields"
              :key="field"
              v-model="form.secrets[field]"
              type="password"
              class="extim-input"
              :placeholder="field"
            />
            <input
              v-if="p.id === 'dingtalk' || p.id === 'wecom'"
              v-model="form.webhookUrl"
              class="extim-input"
              :placeholder="isZh ? '可选出站 Webhook URL' : 'Optional outbound webhook URL'"
            />
            <label class="extim-switch-row">
              <UiSwitch v-model="form.requirePairing" />
              <span>{{ isZh ? '启用陌生人配对码审批保护' : 'Require pairing approval' }}</span>
            </label>
            <UiButton size="sm" @click="saveConnection">
              {{ isZh ? '保存并连接' : 'Save & Connect' }}
            </UiButton>
          </template>
        </div>
      </article>
    </section>

    <section v-if="connections.length > 0" class="extim-card">
      <h4>{{ isZh ? '已配置连接' : 'Active Connections' }}</h4>
      <div v-for="conn in connections" :key="conn.id" class="extim-row">
        <div>
          <strong>{{ conn.display_name }}</strong>
          <span class="extim-muted"> ({{ conn.platform }} → {{ conn.target_kind }})</span>
          <UiBadge :variant="conn.runtime_status === 'connected' ? 'default' : 'secondary'" style="margin-left: 6px;">
            {{ conn.runtime_status }}
          </UiBadge>
        </div>
        <div class="extim-actions">
          <UiButton variant="ghost" size="icon" @click="reconnect(conn.id)">
            <RefreshCw :size="13" />
          </UiButton>
          <UiButton variant="ghost" size="icon" @click="removeConnection(conn.id)">
            <Trash2 :size="13" />
          </UiButton>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.extim-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.extim-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.extim-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
.extim-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.extim-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.extim-actions,
.extim-target-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.extim-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
}
.extim-input {
  height: 32px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-base, transparent);
  color: inherit;
  padding: 0 10px;
  font-size: 12px;
}
.extim-switch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.extim-muted {
  font-size: 12px;
  opacity: 0.72;
  margin: 0;
}
.extim-notice {
  font-size: 12px;
  line-height: 1.5;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(127, 127, 127, 0.08);
}
.extim-error {
  color: var(--danger, #e5484d);
  font-size: 12px;
  margin: 0;
}
.extim-qr-text {
  font-size: 11px;
  word-break: break-all;
  padding: 6px;
  border-radius: 6px;
  background: rgba(127, 127, 127, 0.12);
}
</style>
