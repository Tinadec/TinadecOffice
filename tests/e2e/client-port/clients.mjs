function endpointPath(path, endpoint = 'local') {
  if (!endpoint.startsWith('peer:')) return path
  const deviceId = encodeURIComponent(endpoint.slice('peer:'.length))
  if (path.startsWith('/api/v1/peers/')) return path
  return `/api/v1/peers/${deviceId}/proxy${path}`
}

export class DirectGatewayClient {
  constructor(baseUrl, endpoint = 'local', options = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.endpoint = endpoint
    this.hostControlToken = options.hostControlToken || process.env.TINADEC_E2E_HOST_TOKEN || 'client-port-test-host'
    this.storageId = options.storageId || 'user'
    this.clientName = options.clientName || 'direct'
    this.trace = typeof options.trace === 'function' ? options.trace : Array.isArray(options.trace) ? (event) => options.trace.push(event) : () => {}
  }

  async request(path, options = {}) {
    const routedPath = endpointPath(path, this.endpoint)
    const url = `${this.baseUrl}${routedPath}`
    const requestHeaders = { accept: 'application/json', 'x-tinadec-host-control': this.hostControlToken, 'x-tinadec-storage-id': this.storageId, ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) }
    const startedAt = Date.now()
    this.trace({ type: 'http.request', client: this.clientName, endpoint: this.endpoint, method: options.method || 'GET', path, routedPath, storageId: this.storageId, requestId: requestHeaders['x-request-id'] || null, body: options.body ? safeJson(options.body) : null })
    let response
    try {
      response = await fetch(url, { ...options, headers: requestHeaders })
    } catch (error) {
      this.trace({ type: 'http.error', client: this.clientName, endpoint: this.endpoint, method: options.method || 'GET', path, routedPath, storageId: this.storageId, elapsedMs: Date.now() - startedAt, error: String(error?.message || error) })
      throw error
    }
    const text = await response.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch { body = text }
    this.trace({ type: 'http.response', client: this.clientName, endpoint: this.endpoint, method: options.method || 'GET', path, routedPath, storageId: this.storageId, status: response.status, elapsedMs: Date.now() - startedAt, responseHeaders: pickHeaders(response.headers), body: summarize(body) })
    if (!response.ok) { const error = new Error(body?.message || body?.detail || `${response.status} ${path}`); error.status = response.status; error.body = body; error.path = path; throw error }
    return { response, body }
  }

  get(path, options) { return this.request(path, { ...options, method: 'GET' }) }
  post(path, body, options) { return this.request(path, { ...options, method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }) }
  put(path, body, options) { return this.request(path, { ...options, method: 'PUT', body: JSON.stringify(body) }) }

  listProjects() { return this.get('/api/v1/projects') }
  createSession(projectId, title) { return this.post('/api/v1/sessions', { ...(projectId ? { project_id: projectId } : {}), title }) }
  listSessions(projectId) { return this.get(`/api/v1/sessions${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`) }
  createInteraction(sessionId, input) { return this.post(`/api/v1/sessions/${encodeURIComponent(sessionId)}/interactions`, input) }
  listMessages(sessionId) { return this.get(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`) }
  runStream(runId, cursor = 0) { return this.stream(`/api/v1/runs/${encodeURIComponent(runId)}/stream?after_seq=${cursor}`) }

  async stream(path) {
    const routedPath = endpointPath(path, this.endpoint)
    const startedAt = Date.now()
    this.trace({ type: 'sse.request', client: this.clientName, endpoint: this.endpoint, path, routedPath, storageId: this.storageId })
    const response = await fetch(`${this.baseUrl}${routedPath}`, { headers: { accept: 'text/event-stream', 'x-tinadec-host-control': this.hostControlToken, 'x-tinadec-storage-id': this.storageId } })
    if (!response.ok) throw new Error(`stream ${response.status}`)
    const text = await response.text()
    const frames = text.split(/\n\n+/).map((block) => {
      const id = block.match(/^id:\s*(.+)$/m)?.[1]
      const event = block.match(/^event:\s*(.+)$/m)?.[1]
      const data = block.match(/^data:\s*(.+)$/m)?.[1]
      return { id: id ? Number(id) : null, event: event || null, data: data && data !== '[DONE]' ? JSON.parse(data) : data || null }
    }).filter((frame) => frame.id !== null || frame.event || frame.data)
    this.trace({ type: 'sse.response', client: this.clientName, endpoint: this.endpoint, path, routedPath, storageId: this.storageId, elapsedMs: Date.now() - startedAt, frameCount: frames.length, frames: frames.map((frame) => ({ id: frame.id, event: frame.event, data: summarize(frame.data) })) })
    return frames
  }
}

function safeJson(value) {
  try { return summarize(JSON.parse(String(value))) } catch { return String(value).slice(0, 2000) }
}

function summarize(value) {
  if (typeof value === 'string') return value.length > 2000 ? `${value.slice(0, 2000)}…` : value
  if (Array.isArray(value)) return value.slice(0, 20).map(summarize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value).slice(0, 80)) out[key] = /token|secret|password|api_key|authorization/i.test(key) ? '[redacted]' : summarize(item)
    return out
  }
  return value
}

function pickHeaders(headers) {
  const out = {}
  for (const key of ['content-type', 'etag', 'x-request-id', 'last-event-id', 'server-timing']) {
    const value = headers.get(key)
    if (value) out[key] = value
  }
  return out
}

// This adapter intentionally follows the generated schema's public method names while
// remaining runnable from the Node/Bun black-box runner. It never imports application
// internals; its only dependency is the generated external HTTP contract.
export class GeneratedContractClient extends DirectGatewayClient {
  // Method names mirror the generated Desktop client contract; transport remains the
  // public Gateway port so this adapter is still a black-box client.
}
