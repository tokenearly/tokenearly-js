'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');

const bin = path.join(__dirname, '..', 'bin', 'tokenearly.js');
const options = { timeout: 10000 };
const key = 'test-bridge-api-key-123';
const version = '2025-06-18';
const request = (id, method) => ({ jsonrpc: '2.0', id, method });
const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });

async function endpoint(t, handle) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    calls.push({ message, headers: req.headers, method: req.method, url: req.url });
    handle(message, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { calls, url: `http://127.0.0.1:${server.address().port}/v1/mcp` };
}

function bridge(t, url, env = {}, args = []) {
  const child = spawn(process.execPath, [bin, 'mcp', ...args], {
    env: {
      ...process.env,
      TOKENEARLY_MCP_URL: url,
      TOKENEARLY_API_KEY: '',
      TOKENEARLY_MCP_TIMEOUT: '5',
      ...env,
    },
  });
  t.after(() => child.kill());
  let stderr = '';
  let stdout = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  return {
    write(message) { child.stdin.write(JSON.stringify(message) + '\n'); },
    end() { child.stdin.end(); },
    async next() {
      const line = await lines.next();
      assert.equal(line.done, false, `Expected a JSON-RPC message, stderr: ${stderr}`);
      return JSON.parse(line.value);
    },
    async finish() {
      const [code, signal] = await closed;
      assert.equal(signal, null);
      assert.equal(code, 0, stderr);
      assert.ok(!stdout.includes(key) && !stderr.includes(key), 'API key leaked into output');
      const messages = stdout.trim() ? stdout.trimEnd().split('\n').map(JSON.parse) : [];
      return messages;
    },
  };
}

function json(res, value, status = 200, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

test('mcp posts individual batch members and carries the negotiated version and session', options, async (t) => {
  const init = result(0, { protocolVersion: version });
  const list = result('list', { tools: [] });
  const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const otherNotification = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } };
  const { calls, url } = await endpoint(t, (message, res) => {
    if (message.method === 'initialize') json(res, init, 200, { 'Mcp-Session-Id': 'test-session' });
    else if (message.method === 'tools/list') json(res, list);
    else res.writeHead(message.method === 'notifications/initialized' ? 202 : 204).end();
  });
  const client = bridge(t, 'http://127.0.0.1:1/unused', { TOKENEARLY_API_KEY: key }, ['--url', url]);
  client.write(request(0, 'initialize'));
  client.write([notification, request('list', 'tools/list')]);
  client.write(otherNotification);
  client.end();
  assert.deepEqual(await client.finish(), [init, list]);
  assert.deepEqual(calls.slice(0, 2).map((call) => call.message), [request(0, 'initialize'), notification]);
  assert.deepEqual(calls.slice(2).map((call) => call.message.method).sort(), ['notifications/cancelled', 'tools/list']);
  assert.deepEqual(calls.find((call) => call.message.method === 'tools/list').message, request('list', 'tools/list'));
  for (const { method, url: target, headers } of calls) {
    assert.equal(method, 'POST');
    assert.equal(target, '/v1/mcp');
    assert.match(headers['content-type'], /^application\/json\b/i);
    assert.match(headers.accept, /application\/json/i);
    assert.match(headers.accept, /text\/event-stream/i);
    assert.equal(headers.authorization, `Bearer ${key}`);
  }
  for (const { headers } of calls.slice(1)) {
    assert.equal(headers['mcp-protocol-version'], version);
    assert.equal(headers['mcp-session-id'], 'test-session');
  }
});

test('mcp flushes SSE data frames before the response ends and drains them after stdin closes', options, async (t) => {
  const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } };
  const reply = result(2, { text: 'café' });
  let stream;
  const { url } = await endpoint(t, (_, res) => {
    stream = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write(': ping\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0",\r\n');
    res.write('data: "method":"notifications/progress","params":{"progress":1}}\r\n\r\n');
  });
  const client = bridge(t, url);
  client.write(request(2, 'tools/call'));
  client.end();
  assert.deepEqual(await client.next(), progress);
  stream.end(`data: ${JSON.stringify(reply)}\n\n`);
  assert.deepEqual(await client.finish(), [progress, reply]);
});

test('mcp maps anonymous HTTP failures, includes retry seconds and keeps serving', options, async (t) => {
  const { calls, url } = await endpoint(t, (message, res) => {
    if (message.id === 0) json(res, { error: { code: 'api_key_required' } }, 401);
    else if (message.id === 1) json(res, { error: { code: 'rate_limited' } }, 429, { 'Retry-After': '17' });
    else json(res, result(2, { tools: [] }));
  });
  const client = bridge(t, url);
  for (const [id, method] of ['tools/call', 'tools/call', 'tools/list'].entries()) client.write(request(id, method));
  client.end();
  const replies = (await client.finish()).sort((a, b) => a.id - b.id);
  assert.deepEqual(replies.map((r) => [r.jsonrpc, r.id]), [['2.0', 0], ['2.0', 1], ['2.0', 2]]);
  assert.equal(replies[0].error.code, -32000);
  assert.match(replies[0].error.message, /401/);
  assert.match(replies[0].error.message, /api_key_required/);
  assert.equal(replies[1].error.code, -32000);
  assert.match(replies[1].error.message, /429/);
  assert.match(replies[1].error.message, /rate_limited/);
  assert.match(replies[1].error.message, /\b17\b/);
  assert.deepEqual(replies[2], result(2, { tools: [] }));
  assert.ok(calls.every(({ headers }) => headers.authorization === undefined));
});

test('mcp protects the key in server diagnostics and maps interrupted requests and timeouts', options, async (t) => {
  const { url } = await endpoint(t, (message, res) => {
    if (message.id === 'secret' || message.id === undefined) {
      json(res, { error: { code: 'denied', message: `Bad token: ${key}` } }, 403);
    }
    else if (message.id === 'reset') res.destroy();
    // Leave the timeout request pending.
  });
  const client = bridge(t, url, { TOKENEARLY_API_KEY: key, TOKENEARLY_MCP_TIMEOUT: '0.8' });
  for (const id of ['secret', 'reset', 'timeout']) client.write(request(id, 'tools/call'));
  client.write({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } });
  client.end();
  const replies = await client.finish();
  assert.deepEqual(replies.map((r) => r.id).sort(), ['reset', 'secret', 'timeout']);
  assert.ok(replies.every((r) => r.jsonrpc === '2.0' && r.error.code === -32000));
  assert.match(replies.find((r) => r.id === 'secret').error.message, /denied/);
  assert.match(replies.find((r) => r.id === 'timeout').error.message, /timed?\s*out/i);
});

test('mcp help contains local client configuration and rejects remote plaintext HTTP', () => {
  const help = spawnSync(process.execPath, [bin, 'mcp', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  for (const label of ['--url', 'Claude Desktop', 'Cursor', 'mcpServers', 'npx']) assert.ok(help.stdout.includes(label));
  const invalid = spawnSync(process.execPath, [bin, 'mcp', '--url', 'http://remote.example.invalid'], { encoding: 'utf8', input: '' });
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, '');
});
