# Changelog

## Unreleased

- Added `tokenearly mcp` so AI assistants that launch local stdio servers can connect to Tokenearly's remote MCP endpoint.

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
