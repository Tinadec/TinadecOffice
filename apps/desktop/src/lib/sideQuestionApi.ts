import { ref } from 'vue'
import i18n from '@/i18n'
import { ApiError, apiErrorMessage } from './apiError'
import { readBackendResponse } from './backendRequest'
import { currentEndpointScope, rewriteApiPathForEndpoint, type EndpointInput } from './endpointScope'
import { isElectronHost, resolveWebGatewayBase } from './hostConnection'
import {
  captureStorageId,
  normalizeStorageRequest,
  rememberStorageResult,
  storageHeaders,
  type StorageRequestOptions,
} from './storageScope'

export interface SideQuestionResponseDto {
  run_id: string
  parent_run_id: string
  turn_id: string
  message_id: string
  existing: boolean
  run_kind: string
}

export interface SideQuestionItemDto {
  run_id: string
  parent_run_id: string
  status: string
  question: string
  answer?: string | null
  created_at: string
  updated_at: string
}

export interface SideQuestionListResponseDto {
  parent_run_id: string
  session_id: string
  items: SideQuestionItemDto[]
}

export interface SideQuestionRequestOptions {
  signal?: AbortSignal
  storageId?: string
  endpointId?: EndpointInput
}

export interface PendingSideQuestionTrigger {
  nonce: number
  question: string
  sessionId: string | null
  parentRunId: string | null
}

/**
 * Shared trigger bus so `/btw <question>` invoked from ComposerBar, CommandPalette,
 * or SideChatPanel routes through one single SideChat surface.
 */
export const pendingSideQuestionTrigger = ref<PendingSideQuestionTrigger | null>(null)
let triggerNonce = 0

export function triggerSideQuestion(input: {
  question: string
  sessionId?: string | null
  parentRunId?: string | null
}): PendingSideQuestionTrigger {
  triggerNonce += 1
  const payload: PendingSideQuestionTrigger = {
    nonce: triggerNonce,
    question: input.question.trim(),
    sessionId: input.sessionId ?? null,
    parentRunId: input.parentRunId ?? null,
  }
  pendingSideQuestionTrigger.value = payload
  return payload
}

export function clearPendingSideQuestionTrigger(nonce?: number): void {
  if (nonce !== undefined && pendingSideQuestionTrigger.value?.nonce !== nonce) return
  pendingSideQuestionTrigger.value = null
}

function resolveGatewayUrl(): string {
  if (typeof window !== 'undefined') {
    const bridgeUrl = window.tinadec?.gatewayUrl?.()
    if (bridgeUrl) return bridgeUrl.replace(/\/+$/, '')
    if (!isElectronHost()) {
      return resolveWebGatewayBase().replace(/\/+$/, '')
    }
  }
  return 'http://127.0.0.1:48730'
}

async function requestJson<T>(path: string, init?: StorageRequestOptions): Promise<T> {
  const gatewayUrl = resolveGatewayUrl()
  const endpointScope = currentEndpointScope(init?.endpointId)
  const storageId = captureStorageId(path, { ...init, endpointId: endpointScope })
  const normalized = normalizeStorageRequest(path, { ...init, endpointId: endpointScope })
  const routedPath = rewriteApiPathForEndpoint(normalized.path, endpointScope, { gatewayBase: gatewayUrl })
  const headers = storageHeaders(path, { ...init, storageId, endpointId: endpointScope })
  if (!headers.has('accept')) headers.set('accept', 'application/json')
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json')

  const { response, text } = await readBackendResponse(
    `${gatewayUrl}${routedPath}`,
    routedPath,
    { ...init, body: normalized.body, headers },
    { storageId },
  )

  let data: unknown = null
  if (text.length > 0) {
    try {
      data = JSON.parse(text)
    } catch {
      const msg = i18n.global.te('errors.invalidServerResponse')
        ? i18n.global.t('errors.invalidServerResponse', { text: text.substring(0, 200) })
        : `Invalid server response: ${text.substring(0, 200)}`
      throw new Error(msg)
    }
  }

  if (!response.ok) {
    throw new ApiError(apiErrorMessage(data, response.statusText), response.status, data, { storageId })
  }

  rememberStorageResult(path, data, storageId, endpointScope)
  return data as T
}

export async function askRunSideQuestion(
  parentRunId: string,
  question: string,
  options?: SideQuestionRequestOptions & { clientMessageId?: string },
): Promise<SideQuestionResponseDto> {
  const cleanRunId = parentRunId.trim()
  const cleanQuestion = question.trim()
  if (!cleanRunId || !cleanQuestion) {
    throw new Error('parentRunId and non-empty question are required.')
  }
  return requestJson<SideQuestionResponseDto>(
    `/api/v1/runs/${encodeURIComponent(cleanRunId)}/side-questions`,
    {
      method: 'POST',
      body: JSON.stringify({
        question: cleanQuestion,
        ...(options?.clientMessageId ? { client_message_id: options.clientMessageId } : {}),
      }),
      signal: options?.signal,
      storageId: options?.storageId,
      endpointId: options?.endpointId,
    },
  )
}

export async function listRunSideQuestions(
  parentRunId: string,
  options?: SideQuestionRequestOptions,
): Promise<SideQuestionListResponseDto> {
  const cleanRunId = parentRunId.trim()
  if (!cleanRunId) {
    return { parent_run_id: '', session_id: '', items: [] }
  }
  return requestJson<SideQuestionListResponseDto>(
    `/api/v1/runs/${encodeURIComponent(cleanRunId)}/side-questions`,
    {
      method: 'GET',
      signal: options?.signal,
      storageId: options?.storageId,
      endpointId: options?.endpointId,
    },
  )
}

export const sideQuestionApi = {
  ask: askRunSideQuestion,
  list: listRunSideQuestions,
}
