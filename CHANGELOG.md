# Changelog

## 0.2.1

- Documentation only: the README now links to [stream-examples](https://github.com/tokenearly/stream-examples) (formerly webhook-examples), which shows how to connect to the real-time stream with an API key. No code changes.

## 0.2.0

- New `tokenearly mcp` command: a stdio bridge that lets AI assistants which launch local commands (Claude Desktop, Cursor and others) use Tokenearly's remote MCP server at `https://api.tokenearly.com/v1/mcp`. Configure it as `npx -y tokenearly mcp`; set `TOKENEARLY_API_KEY` to send your API key as a bearer token. `initialize` and `tools/list` work without a key. `--url` or `TOKENEARLY_MCP_URL` overrides the endpoint (HTTPS, or HTTP on localhost) and `TOKENEARLY_MCP_TIMEOUT` sets the per-request timeout. JSON and SSE responses are relayed; HTTP errors, timeouts and network failures come back as JSON-RPC errors, and the key is redacted from anything the bridge writes. Requires Node.js 18 or later.
- The feed client and existing commands are unchanged.

## 0.1.4

- README: the closing product description now matches the current Tokenearly definition. X account tracking covers posts, replies, reposts, avatar and bio changes; new follows are no longer monitored. The listings feed test fixture is regenerated from the live feed. No code changes.

## 0.1.3

- README: exchange coverage is described as 10+ exchanges. No code changes.

## 0.1.2

- README: sample output regenerated from the live feed. The feed now excludes stock perpetuals, commodity and pre-IPO contracts, new features for already-listed tokens, migrations and promotional events, so 30-day counts are lower than in earlier samples. No code changes.

## 0.1.1

- Releases are now published from GitHub Actions via npm trusted publishing (OIDC). No functional changes.

## 0.1.0

- Initial release: `listings`, `exchanges` and `watch` commands plus the Node.js client.
