/**
 * Small text WebSocket bridge used by the worker side of a peer tunnel.
 *
 * The peer protocol carries a WebSocket as multiplexed `ws.*` frames.  Once a
 * stream is admitted by PeerPolicyGuard, this bridge connects that stream to a
 * Core WebSocket endpoint and keeps the two sockets independent: the remote
 * controller never receives a direct Core origin and Core never sees the
 * controller's untrusted privilege headers.
 */

import type { WsTerminalClient, WsTerminalSession } from './wsTerminalProxy.js';

export interface CoreWebSocketBridgeOptions {
  ws: WsTerminalClient;
  coreUrl: string;
  path: string;
  query?: string;
  headers?: Record<string, string>;
}

function toWebSocketUrl(base: string, path: string, query?: string): string {
  const url = new URL(path, base.replace(/^http/i, 'ws'));
  if (query) {
    const source = new URLSearchParams(query.replace(/^\?/, ''));
    for (const [key, value] of source.entries()) {
      // `session_id` is a peer-tunnel routing hint consumed by the worker;
      // Core already receives the session id in the path.
      if (key !== 'session_id') url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

function sendText(ws: WsTerminalClient, value: unknown): void {
  try {
    if (typeof value === 'string') {
      ws.send(value);
    } else if (value instanceof ArrayBuffer) {
      ws.send(Buffer.from(value).toString('utf8'));
    } else if (ArrayBuffer.isView(value)) {
      ws.send(Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8'));
    } else {
      ws.send(String(value));
    }
  } catch {
    // The downstream peer stream may have closed concurrently.
  }
}

/** Bridge a peer-tunnel text stream to a Core WebSocket endpoint. */
export function createCoreWebSocketBridgeSession(
  options: CoreWebSocketBridgeOptions,
): WsTerminalSession {
  let closed = false;
  let upstream: WebSocket | null = null;
  const pending: string[] = [];

  const closeDownstream = (code = 1011, reason = 'Core WebSocket disconnected.'): void => {
    if (closed) return;
    closed = true;
    try {
      options.ws.close(code, reason);
    } catch {
      // Already closed.
    }
  };

  try {
    const targetUrl = toWebSocketUrl(options.coreUrl, options.path, options.query);
    upstream = new WebSocket(targetUrl, { headers: options.headers ?? {} } as never);

    upstream.onopen = () => {
      if (closed || !upstream) return;
      while (pending.length > 0 && upstream.readyState === WebSocket.OPEN) {
        upstream.send(pending.shift()!);
      }
    };

    upstream.onmessage = (event) => {
      if (closed) return;
      sendText(options.ws, event.data);
    };

    upstream.onerror = () => {
      closeDownstream(1011, 'Core WebSocket connection failed.');
    };

    upstream.onclose = (event) => {
      if (closed) return;
      closeDownstream(event.code || 1011, event.reason || 'Core WebSocket closed.');
    };
  } catch {
    closeDownstream(1011, 'Failed to connect to Core WebSocket.');
  }

  return {
    onMessage(raw) {
      if (closed) return;
      const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
      if (upstream?.readyState === WebSocket.OPEN) {
        upstream.send(text);
      } else if (upstream?.readyState === WebSocket.CONNECTING && pending.length < 128) {
        pending.push(text);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      pending.length = 0;
      if (upstream) {
        try {
          upstream.close();
        } catch {
          // Already closed.
        }
        upstream = null;
      }
    },
  };
}

