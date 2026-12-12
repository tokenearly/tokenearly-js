'use strict';

const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');

class RemoteError extends Error {}

function isMessage(value) {
  return value?.jsonrpc === '2.0' && (typeof value.method === 'string' ||
    (Object.hasOwn(value, 'id') && (Object.hasOwn(value, 'result') || Object.hasOwn(value, 'error'))));
}

// A server may echo an authorization header in an error or a tool result.
// Redact string values and property names before re-encoding the JSON.
function redact(value, key) {
  if (!key) return value;
  if (typeof value === 'string') return value.replaceAll(key, '[REDACTED]');
  if (Array.isArray(value)) return value.map((item) => redact(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) =>
      [redact(name, key), redact(item, key)]));
  }
  return value;
}

function retrySeconds(header) {
  if (!header) return;
  if (/^\d+$/.test(header)) return Number(header);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

async function httpError(response) {
  let message = `HTTP ${response.status}`;
  const body = await response.json().catch(() => null);
  const error = body?.error;
  if (typeof error?.code === 'string' || typeof error?.code === 'number') {
    message += ` (${error.code})`;
  }
  if (typeof error?.message === 'string') message += `: ${error.message}`;
  if (response.status === 429) {
    const seconds = retrySeconds(response.headers.get('Retry-After'));
    if (seconds !== undefined) message += `; Retry-After: ${seconds} seconds`;
  }
  return new RemoteError(message);
}

function parseRemote(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RemoteError('Invalid JSON from MCP server');
  }
}

async function readEvents(body, receive) {
  const input = Readable.fromWeb(body);
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  let first = true;
  let data = [];
  try {
    for await (let line of lines) {
      if (first) {
        line = line.replace(/^\uFEFF/, '');
        first = false;
      }
      if (line === '') {
        const text = data.join('\n');
        data = [];
        if (text.trim()) receive(parseRemote(text));
      } else if (line === 'data') {
        data.push('');
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

async function runMcp({ url, apiKey, timeout, stdin, stdout, stderr, signal, fetch: fetchImpl = globalThis.fetch }) {
  let protocolVersion;
  let sessionId;
  const controllers = new Set();
  const pending = new Set();
  const lines = createInterface({ input: stdin, crlfDelay: Infinity, terminal: false });

  function write(message) {
    stdout.write(JSON.stringify(redact(message, apiKey)) + '\n');
  }

  function report(id, code, message) {
    if (id === undefined) stderr.write(redact(`tokenearly mcp: ${message}\n`, apiKey));
    else write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  async function post(request, finishHandshake) {
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    let answered = false;

    function receive(payload) {
      const messages = Array.isArray(payload) ? payload : [payload];
      if (!messages.length || !messages.every(isMessage)) {
        throw new RemoteError('Invalid JSON-RPC message from MCP server');
      }
      for (const message of messages) {
        if (request.id === undefined || message.id !== request.id || message.method !== undefined) continue;
        answered = true;
        if (request.method === 'initialize' && typeof message.result?.protocolVersion === 'string') {
          protocolVersion = message.result.protocolVersion;
        }
        finishHandshake?.();
      }
      write(payload);
    }

    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;

      const response = await fetchImpl(url, {
        method: 'POST', headers, body: JSON.stringify(request),
        redirect: 'manual', signal: controller.signal,
      });
      if (!response.ok) throw await httpError(response);
      sessionId = response.headers.get('Mcp-Session-Id') || sessionId;
      if (response.status === 202 || !response.body) {
        await response.body?.cancel();
        return;
      }
      const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (type === 'text/event-stream') {
        await readEvents(response.body, receive);
      } else {
        const text = await response.text();
        if (text.trim()) receive(parseRemote(text));
      }
    } catch (err) {
      if (!answered && !signal?.aborted) {
        let message = 'MCP network request failed';
        if (err instanceof RemoteError) message = err.message;
        else if (controller.signal.aborted) message = 'MCP request timed out';
        report(request.id, -32000, message);
      }
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
  }

  // Pipelined requests need the negotiated headers. A client response to a
  // server request must still pass through while a handshake stream is open.
  let handshake;
  function dispatch(request) {
    if (!isMessage(request)) {
      report(null, -32600, 'Invalid JSON-RPC request');
      return;
    }
    const previous = request.method && handshake;
    let finishHandshake;
    if (request.method === 'initialize' || request.method === 'notifications/initialized') {
      handshake = new Promise((resolve) => { finishHandshake = resolve; });
    }
    const job = (async () => {
      try {
        if (previous) await previous;
        if (!signal?.aborted) await post(request, finishHandshake);
      } finally {
        finishHandshake?.();
      }
    })();
    pending.add(job);
    job.then(() => pending.delete(job), () => pending.delete(job));
  }

  function abort() {
    lines.close();
    for (const controller of controllers) controller.abort();
  }
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) return 0;
    for await (const line of lines) {
      if (!line.trim()) continue;
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        report(null, -32700, 'Invalid JSON');
        continue;
      }
      if (Array.isArray(value) && value.length) value.forEach(dispatch);
      else dispatch(value);
    }
  } finally {
    lines.close();
    await Promise.all(pending);
    signal?.removeEventListener('abort', abort);
  }
  return 0;
}

module.exports = { runMcp };
