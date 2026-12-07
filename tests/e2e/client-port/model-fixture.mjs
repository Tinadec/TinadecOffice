#!/usr/bin/env node
// Deterministic OpenAI-compatible fixture used by the client-port scenarios.
import http from 'node:http'

const host = '127.0.0.1'
const port = Number(process.env.FIXTURE_PORT || 0)
const model = 'tinadec-fixture-1'

const responses = {
  meeting: 'fixture meeting answer: the requested workspace operation completed.',
  planner: '[{"task_key":"fixture-task-1","title":"Complete the fixture task","description":"Deterministic planner task","success_criteria":["executor returns a completion"],"dependencies":[],"required_capabilities":[],"required_tools":[],"priority":1,"risk":"low"}',
  executor: 'fixture executor: task fixture-task-1 completed with deterministic evidence.',
  supervisor: '{"decision":"pass","reasons":["fixture evidence is complete"],"revise_task_indexes":[],"criteria_verdicts":[]}',
  generic: 'fixture acknowledgement: deterministic local model response.',
}

function pickResponse(body) {
  const text = JSON.stringify(body).toLowerCase()
  if (text.includes('supervisor') || text.includes('pass/revise/escalate')) return responses.supervisor
  if (text.includes('planner') || text.includes('only output json')) return responses.planner
  if (text.includes('executor') || text.includes('completion summary')) return responses.executor
  if (text.includes('meeting') || text.includes('user-facing response')) return responses.meeting
  return responses.generic
}

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function completion(body, id) {
  const content = pickResponse(body)
  return {
    id: `chatcmpl-fixture-${id}`,
    object: 'chat.completion',
    created: 1700000000,
    model: body?.model || model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: Math.max(1, Math.ceil(content.length / 4)), total_tokens: Math.max(2, Math.ceil(content.length / 4) + 1) },
  }
}

let requestId = 0
const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${host}`)
  if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { status: 'ok', model })
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return json(res, 200, { object: 'list', data: [{ id: model, object: 'model', created: 1700000000, owned_by: 'tinadec-fixture' }] })
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') return json(res, 404, { error: { type: 'not_found', message: 'fixture route not found' } })
  if (!req.headers.authorization) return json(res, 401, { error: { type: 'invalid_request_error', message: 'missing Authorization' } })
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { return json(res, 400, { error: { type: 'invalid_request_error', message: 'invalid JSON' } }) }
    const id = ++requestId
    if (body.stream !== true) return json(res, 200, completion(body, id))
    const content = completion(body, id).choices[0].message.content
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
    const pieces = content.match(/.{1,24}/g) || [content]
    const emit = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`)
    emit({ id: `chatcmpl-fixture-${id}`, object: 'chat.completion.chunk', created: 1700000000, model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
    for (const piece of pieces) emit({ id: `chatcmpl-fixture-${id}`, object: 'chat.completion.chunk', created: 1700000000, model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
    emit({ id: `chatcmpl-fixture-${id}`, object: 'chat.completion.chunk', created: 1700000000, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    res.end('data: [DONE]\n\n')
  })
})

server.listen(port, host, () => {
  const address = server.address()
  process.stdout.write(JSON.stringify({ event: 'model_fixture_started', host, port: address.port, model }) + '\n')
})

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
