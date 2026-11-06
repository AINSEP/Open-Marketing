# Higgsfield hosted plugin build handoff — 2026-11-06

Branch: `om/cloud-higgsfield-1106`; base: `24638c3` (`origin/om/cloud-round-1106`).
Latest owner instructions supersede the trim brief's local plugin rewrite and retention of unused typed code.

## CHANGED FILES / running implementation

- Removed `content/agent-plugins/higgsfield-media/**` in its own commit. No replacement fork.
- `apps/server/src/composition/addons.ts` seeds the unchanged `@jini-ai/agent-plugins@0.6.23/higgsfield-media` payload through the existing lifecycle and bundled digest ledger. Disabled until sign-in; existing operator choices remain persisted. Tests compare installed manifest, MCP config, skill and reference bytes against the registry package.
- `apps/server/src/composition/agent-plugin-overlay.ts` is the only runtime reader of the legacy namespace/auth/tool-list keys. It produces neutral OM cards, servers, auth mode and per-tool effects. Rename compatibility is confined to that file.
- `content/agent-plugin-overlays/higgsfield-media.json` supplies trusted OAuth metadata, OM policy and host guidance; it does not change installed plugin bytes. Vendor endpoints and image/video policy are data here, not branches in core.
- Server OAuth contracts/vendors/integrations/composition add issuer-bound Jini discovery, public PKCE registration, sealed redirect-aware client reuse, and activation/reload after callback. Registration is serialized and HTTP carries trace/cancellation. Existing standard exchange remains in use.
- Credentials use Jini `createTokenRefresher` with injected lease/repository/sealer ports. Rotation is stored sealed before returning; the broker rechecks authority. Existing standard protocol, scope and expiry validation are reused.
- Federation reuses its declared Jini HTTP adapter and bearer supplier for discovery and invocation. OAuth credentials resolve afresh from the saved plugin connection, including reconnect. Disconnect refuses egress. Policy/schema changes are checked before dispatch.
- Hosted unknown-cost generation maps to an owner-only ordinary write card through the existing jobs path. The exact card says account credits / unknown cost, has no Always allow, and is outside the USD daily allowance. `ad_spend` and internal policies remain unavailable. No change to the typed financial branch or Meta plugin.
- `agent_plugin_connect` maps to existing OAuth start/status and activation. `media_import_from_url` maps to guarded Media import with operation identity and rights provenance. URL digests are optional; computed hashes deduplicate storage. Supplied wrong digests still fail.

## TESTS

- Media-library: **112/112 pass**. New missing-digest regression fails on base and passes with the fix.
- Credentials: **166/166 pass**, including leased refresh and sealed persist-before-return.
- Federation: **151/151 pass**, including shared adapter suites.
- Server: full run **1255 pass / 5 fail (1260 total)**. The two timed-out boot/catalog cases both pass when retried with one worker and unchanged time limits. Remaining three failures were reproduced on isolated base `24638c3`: bundled `builtIn` response mismatch (`addons.test.ts:189`), existing prompt-key redaction failure (`integration-connection-card.test.ts:197`), media-details HTTP failure (`owner-api.test.ts:347`). Tests were not weakened.
- All new hosted flow/policy/reconnect/payload tests pass. One test exercises actual Jini public OAuth with synthetic transport, exact image approval, fake MCP generation/status and guarded canonical Media import. No provider network or spend.
- Affected package builds/typechecks and repository-wide typechecks pass. Graph/specifier boundaries pass. Metrics pass: 1074 sources, 30552 functions; cyclomatic/NLOC remain reported, not gated.
- `pnpm om:check` fails at existing lint violations and stale generated outputs outside this job. Changed-file ESLint reports only the boot root's existing cognitive complexity 12; the identical error was verified on the base. Other existing errors include studio component callbacks, chart-provider signatures and Meta translation complexity 24.
- Engineering gates: initial 91/93 pass with two timeouts; relocation passes on retry. The utility-signature case still times out at its unchanged five-second limit (92 cases pass across runs). No assertion, gate or timeout was relaxed.

## CONTRACTS / MIGRATIONS

Public Media request `expectedDigest` is now optional. Added host tool aliases and optional internal exact-card review text. No shared contract package, dependency, lockfile or migration changes. No live migration, Higgsfield request, registration or spend was performed.

## REUSE / JINI NEEDS / payload limits

Jini owns plugin bytes, lifecycle/digests, OAuth metadata parsing, registration, PKCE/exchange/refresh coordination and HTTP MCP sessions. OM retains its existing scoped sealed repository, credential locks, outbox, exact approvals and guarded Media importer. No Tovu host implementation was copied.

- Upstream request: replace legacy host-specific manifest keys with a host-neutral schema. Current compatibility is isolated in the one adapter.
- `@jini-ai/mcp` is not a declared server dependency; its already-declared federation-package adapter is reused without a dependency change. `reload.ts` is present upstream but targets Jini's registry/admission model; OM reuses its existing store reload rather than introducing another registry.
- The unchanged skill assumes per-plugin learned-memory tools, Tovu-only connection/probe/recovery tools and tool IDs. Those APIs are not implemented here; the overlay directs it to OM discovery, sign-in and status. The two requested public names (`agent_plugin_connect`, `media_import_from_url`) are provided.
- Jini's video workflow is deferred by OM's image-only scope; `generate_video` is explicitly unavailable. OM imports bounded still images, not video or animation. The skill's immediately public `media.publicUrl` semantics are unavailable; OM returns a canonical Media ID under existing authenticated serving.
- Rights provenance is required for import, unlike the portable skill's minimal URL example. The overlay instructs the agent to provide actual evidence and never invent it. Historical models/tool examples are not current entitlement guarantees. The first real owner sign-in/image remains the vendor acceptance test.
- Required AI-Dev-Shop instructions were unavailable locally; the attempted repository fetch returned `Repository not found`. OM's available AGENTS, RULES and COMMON were followed.

## HANDOFF

The owner drives the first real sign-in and approved image through OM chat after the build. That sign-in creates a real OAuth client; an approved generation uses account credits. Unknown outcomes must be reconciled, never blindly resubmitted. Live registration, current tool/result shapes and CDN admissibility remain unverified by this no-spend build.
