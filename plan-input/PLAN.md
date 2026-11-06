# PLAN: Jini agent plugins that run in any host (2026-11-06)

Read-only planning. Nothing built, run or installed. Code read: AINSEP/Tovu and AINSEP/Jini at `cloud/plugins-anywhere` (shallow clones), plus OM at this branch (`b0bfa19`, which already holds the Higgsfield build `a3da904`). Paths: **T** = `Tovu/apps/website/src/`, **J** = `Jini/packages/`, **OM** = this repo. One read-only helper compared external-mcp, custom-credentials and api-connections with Jini. Its findings are marked (h). They are grep- and header-level.

**UNVERIFIED overall:** I found no OM document numbering "15-odd needs". The numbers N1-N16 in §1 are my own consolidation of the audit's §2-§5 items. Renumber them if the owner has a list.

## 0. Starting point and what plugins-anywhere changed

- The plugins-anywhere report says all 34 bundled manifests now use `extensions.jini`, with neutral keys. Legacy `extensions.tovu` and prefixed aliases are read until at least 2027-05-06, and there is no clock-based refusal (`cloud/reports/plugins-anywhere.md`, "Compatibility period"). Jini parses the metadata: `readAgentPluginMetadata(required, optional)` (J `agent-plugins/src/lifecycle/metadata.ts:42`).
- That fixes two audit points:
  - The namespace caveat on `resolveAgentPluginIdentityNamespace` (report, "Bugs found", 3rd item; `core/identity-namespace.ts:5,23`).
  - Most of the "manifest namespace" prerequisite.
- **New blocker for OM.** The Higgsfield overlay hard-parses the legacy key: `z...parse(extensions.tovu)` (OM `apps/server/src/composition/agent-plugin-overlay.ts:17-21`). OM pins exactly `0.6.23` (OM `apps/server/package.json:22`, `features/plugins/package.json:21`). Higgsfield's payload on the branch is `1.1.1`, with only `extensions.jini`. On a Jini bump, OM's Higgsfield therefore throws at seed. Batch B0 fixes this first.
- The generic contribution loader already exists and takes a host-chosen filename. Jini never names a `tovu-*.json` file in source (grep: zero hits in `J`, non-test).
  - `defineExecutablePluginContribution` (J `agent-plugins/src/lifecycle/contribution-loader.ts:107`)
  - `defineProviderContribution` (`provider-contribution.ts:44`)
  - `defineAgentPluginToolContribution({filename})` (`lifecycle/tools/definition.ts:38`)
- Tovu's "Jini extraction backlog" (Tovu `.cloud-coord/round2-progress.md:19`) has three rows:
  1. `createTtlCache` is **already moved**: J `platform/src/mail/mail-status-cache.ts` exists and T `server/runtime/boot/mail-status-cache.ts` is gone.
  2. The mail provider-setup parser (T `features/agent-plugins/mail-provider-setup.ts:1` "Jini candidate") is still open. It goes into B5-mail.
  3. The email renderer (T `features/email-templates/render.ts`) is still open. It goes into B7, behind `@jini-ai/platform/mail`.

## 1. Groups: move, stay, ports, size, needs served

Needs:
- N1 manifest/namespace read
- N2 one card contract
- N3 OM tool adapter
- N4 connect from chat
- N5 hosted-MCP probe/admissions/reauth
- N6 hosted-MCP OAuth
- N7 `credential_save`
- N8 `custom_credential_*`
- N9 write-files/source control
- N10 `media_import_from_url`
- N11 mail
- N12 DNS/TLS
- N13 deploy ops/static publish
- N14 executable tools + API connections + admin surfaces (Google Workspace)
- N15 small tools (ask-choice, web fetch, `provider_status`, write-note)
- N16 backup/site profile/evidence

Sizes are production lines moved to Jini / new lines added (ports, adapters). Test lines are extra, about 1-1.5x.

| Group (Tovu lines, prod) | Moves to Jini | Stays in Tovu, why | Ports | Move / add | Needs |
|---|---|---|---|---|---|
| **external-mcp** (5,935) | Record validation, env/args parsing, views, and conversion to federation configs from `external-mcp-store.ts` (1,657; parsers `:169,:228,:833`, `toResolvedFederatedConnections :738`) (h). The MCP OAuth/device service `external-mcp-oauth.ts` (1,248), which already builds on `@jini-ai/oauth` (`:34`) (h). Types and `ExternalMcpServerRepoPort` from `contracts.ts:116` (h). `save-form.ts` (308). The operations and reauth tools. Target `@jini-ai/mcp/federation/tools` | `external-mcp-repo.ts` (260, Kysely/DB schema). `tool-registrations.ts` wiring: `process.env.TOVU_PUBLIC_URL :156`, `requireToolPermission :446` (h). Sealer and vault binding. Tovu settings deep link (`oauth.ts:136`) | Record repo (exists in T, moves). Sealer. Public origin. Deep-link builder. URL guard (T wraps Jini's `assertSafeProviderEndpoint`). Messages. Clock | ~2,600 / ~300 | N5, N6 |
| **agent-plugins** (9,376) | Connect (`connect-tool.ts` 621, with `TOVU_PUBLIC_URL` at `:91-93`). The `plugins_set_enabled` generic branch. `provider_status`, write-note. Mail provider-setup parser. `federate-mcp.ts` provisioning (563) is generic over the record-repo port. Target `@jini-ai/agent-plugins/lifecycle/host-tools` | `.tovu-plugin` site-plugin family, DDL hook, Tovu-owned plugins/overlays, `host-plugin-guidance.ts`, install/upload UI, `tool-registrations.ts` (1,104) wiring | Plugin catalog (`listInstalledPlugins`). Roster reload. Public origin. Permission. Messages. Clock | ~1,300 / ~200 | N1, N4, N15 |
| **api-connections** (2,035) | `connect.ts` (217, no Tovu imports found) (h). The `contribution.ts` loader body (230), with the filename made a parameter. Jini has `parseApiConnectionDescriptor` (J `integrations/src/api-connections/descriptor.ts:91`) but no file loader or budgets (h). `surface-connections.ts` (188) implements Jini's `AdminSurfaceConnections` (h). Target `@jini-ai/integrations/api-connections` | `host.ts` (387, `TOVU_API_CONNECTION_CALLBACK_ORIGINS :54`). The vault record store (`vault-stores.ts:92`). The token store already uses Jini's `createVaultOAuthTokenStore` (`:161`) (h) | Filename. Vault scope/kind. Callback origins | ~600 / ~100 | N4, N14 |
| **custom-credentials** (4,317) | Catalogs (`agent-tools.ts` 190, `credential-save-tool.ts` 185). `write-files-validation.ts` limits (`:61-117`). Store CRUD (562) behind a repo port. **Audit correction:** `credentialed-request.ts` (768) is ~580 lines of comments. Its logic is already Jini's `makeCredentialedRequest` (J `integrations/src/credentialed-http/credentialed-request.ts:488`), with redaction (`response-redaction.ts:24-73`) and origin binding (`:26,:88`) (h). Target `@jini-ai/integrations/credentialed-http/tools` | `tool-registrations.ts` (1,245) wiring into deployments, source control, observability and settings (h). Vault kinds. `provider-settings-card.ts` project keys | Credential repo (J has `VendorCredentialSetRepoPort`, `platform/src/secrets/credential-sets/types.ts:53`; whether its semantics match is UNVERIFIED). Sealer. Audit sink. Schemes | ~900 / ~200 | N7, N8, N9 |

The audit's other groups keep its §4 sizing. They are unchanged by this read and UNVERIFIED past header level: mail (N11), DNS (N12), deploy (N13), source control/backup/site (N9, N16) and media (N10).

**Audit corrections**
- "Tovu wrapper 768 mostly audit and diagnostics" was wrong: it is mostly comments, and the move is ~30 code lines (h).
- "`tovu-connections.json`: Jini has `integrations/src/api-connections/*`": only the descriptor parser exists. The loader is Tovu's.
- "`tovu-deploy-targets`: `devops/src/deploy` seam": no parser in Jini. Tovu parses it (`T server/runtime/composition/plugin-credential-cards.ts:4,69`).
- The §11 namespace conflict is mostly resolved by plugins-anywhere (§0).
- The audit predates the overlay, so it missed OM's own legacy reader (§0).
- Precedent to fix, not copy: `@jini-ai/search/tools` hard-codes Tovu permission names (`J search/src/tools.ts:25,27`: `settings.read`, `admin.integrations.manage`). New `./tools` subpaths take the permission names as a required port. Search keeps its constants for compatibility.
- Duplicates (h): `parseAllowedToolNames` exists in both repos with different contracts (T `external-mcp-store.ts:296` throws; J `mcp/src/federation/config.ts:67`). Keep both until B3, then make Tovu's a wrapper.

## 2. The 14 `tovu-*.json` contribution kinds

**Rule.** Leave every filename as it is. Parsers move to the package that owns the logic. Each loader takes `filename` from the host, and the host passes a list, `[preferred, ...legacy]`. Jini plugins keep shipping `tovu-*.json`: renaming one changes the plugin digest and breaks Tovu sites on older hosts. A neutral name (`jini-<kind>.json`) is **aliased, not renamed**: a host may add it to the list later. Neither name ever needs a user action. OM passes the `tovu-*.json` names unchanged.

Shipped by (J `agent-plugins/<id>/`, counted by `find`):

| Kind | Plugins | Parser in Jini today | Loader owner after move | Action |
|---|---|---|---|---|
| agent-tools | google-workspace | yes (`lifecycle/tools/manifest.ts:94`) | agent-plugins/lifecycle/tools | leave |
| admin-surfaces | google-workspace | yes (`admin-surfaces/descriptor.ts:94`) | agent-plugins/admin-surfaces | leave |
| credential-schemes | fly | yes (`integrations/src/credentialed-http/auth-schemes.ts:40`) | integrations/credentialed-http | leave |
| search-providers | meilisearch | yes (`search/src/contribution.ts:106`) | search | leave |
| source-control | github | yes (`devops/src/source-control/registry.ts:64`) | devops/source-control | leave |
| connections | google-workspace | descriptor only | integrations/api-connections (B5) | move loader (T `api-connections/contribution.ts:24`) |
| mail-adapters | resend | engine only | platform/mail (B5) | move parser (T `mail-adapter-registry.ts:45`, 331) |
| deploy-targets | cloudflare, netlify, vercel, github-pages, s3 | no | devops/deploy (B5) | move (T `deploy-targets/registry.ts:36`, 392 + types 231) |
| deploy-ops | fly, github, railway, render | no | devops/deploy (B5) | move (T `deploy-ops/registry.ts:10`, 164) |
| deploy-configs | fly, railway, render | no | devops/deploy (B5) | move (T `deploy-config-registry.ts:30`, 260) |
| form-destinations | cloudflare, google-workspace | no | cms/forms (B5) | move (T `form-destinations/registry.ts:25`, 184 + types 161) |
| object-stores | vercel, s3 | no | platform storage, owner UNVERIFIED (B5) | move (T `object-storage/registry.ts:25`, 188) |
| login-providers | google-login | no | auth/member-login, owner UNVERIFIED (B5) | move (T `member-login/providers.ts:11`, 112) |
| consent | cloudflare, netlify, vercel | no | cookie-consent (B5) | move (T `consent/region-plugins.ts:15`, 128) |

Tovu-only kinds stay in Tovu: `tovu-media-providers`, `tovu-analytics-forwarders`, `tovu-analytics-hooks`, `tovu-site-guide` and `tovu-backup` (T `media-provider-registry.ts:33`, `analytics-provider-registry.ts:25,28`, `site-guide/plugin-contributions.ts:4`, `site-backup/sources.ts:71`). No Jini plugin ships them.

All kinds pass the same trust gate (J `lifecycle/trusted-plugin-files.ts:24-26`). Only the bundled digest can contribute.

## 3. Tovu names inside plugin code

The plugins-anywhere report lists these (section "What remains specific to Tovu"). They split into two classes.
- **Frozen wire names. Never change; document as names.**
  - Cloudflare `TOVU_FORMS` / `TOVU_FORMS_SECRET` bindings, `tovu-forms-*` D1 names, `/_tovu/*` routes (J `agent-plugins/cloudflare/lib/forms.mjs:7-12,121`; `worker/forms-receiver.mjs:24-25,80,276`). Live Workers and D1 databases use them, and a rename would orphan every deployed site's pending submissions.
  - Google Sheets `_tovu_submission_id` / `_tovu_submitted_at` columns (`google-workspace/form-destinations/dedupe.mjs:3`). Existing sheets dedupe on them.
  - Credential labels (`Tovu Mail — Resend API`), `.tovu/managed-files.json`, `.tovu.zip` (report).
  - These are vendor-side data, not Tovu imports, and any host can use them. Optional later: a neutral alias set, with the receiver answering both route families. **Not recommended:** it adds risk and buys nothing.
- **Host setting names. Alias, then let the host resolve.**
  - Google `clientIdEnv: TOVU_GOOGLE_WORKSPACE_OAUTH_*` (`google-workspace/tovu-connections.json:30-31`, with `byoClient: true` at `:28`).
  - `TOVU_GOOGLE_PICKER_*` (`lib/picker-flow.mjs:31`, `tovu-admin-surfaces.json`).
  - `TOVU_S3_*` (`s3-compatible/tovu-object-stores.json:11-17`).
  - Supabase `TOVU_SUPABASE_MCP_*` (`supabase/mcp.json`).
  - Fly `TOVU_RUNTIME_MODE` (`fly/plugin.json`).
  - Change: the parsers in B5 treat these strings as **setting keys** resolved by a host `readSetting({key})` port. Today they are read directly from `process.env`. Tovu's port reads `process.env[key]`, so behavior is identical and deployed sites change nothing. OM's port maps the key to its own config, with no env vars. Plugin bytes stay the same, so there is no digest churn. Fly's preboot advice must keep its exact text (report, "Bugs found").

## 4. Batches (in order; each is one agent under 250k; tests named)

Every Jini batch is additive: a new subpath or a new optional field, with no existing export changed and a changeset. **One integrator** owns Jini releases, changesets, the lockfile and the OM pin. Tovu switches one group per PR, behind its contract tests, after the Jini release lands.

| # | Batch | Depends | Parallel with | Size | Tests that prove it |
|---|---|---|---|---|---|
| **B0** | **OM overlay reads Jini metadata.** `agent-plugin-overlay.ts` uses Jini's reader for both keys (legacy fallback); pin bump to the plugins-anywhere release; Higgsfield unchanged | Jini release published (UNVERIFIED: not yet) | B1 | ~60 lines, 1-2 h, ~100k | OM `addons.test.ts` seeding with 0.6.23 and new payload; overlay unit test with both keys; existing hosted Higgsfield flow test (`HANDOFF` "TESTS") |
| B1 | **Shared host-tool ports + OM adapter.** Jini: `ToolHostPorts` types (`requirePermission`, `askHuman`, `collectSecret`, `messages`, `clock`, guarded http, `readSetting`), injected permission names. OM: `ToolRegistration`→`OmToolDefinition` adapter, one approval card (generalize `humanInteraction`, OM `om-tools.ts:444`) | — | B0, B5x | Jini +250, OM +150; 3 h, ~150k | Jini type/kit unit tests; OM adapter test that a Jini search tool gets one card, risk from `derivedRisk` |
| B2 | **Card contract (N2).** One Jini secret/credential card schema plus a host `saveKind` map (Tovu's six to OM's set, OM `packages/contracts/src/addons/index.ts:183`) | B1 | B3a, B5x | +300; 3 h, ~150k | Jini card parse tests; Tovu `plugin-credential-cards.unit.test.ts` unchanged; OM card mapping test |
| B3a | **Hosted-MCP operations (N5).** Move probe, admissions, reauth (`operations-tools.ts`, `assistant/external-mcp-reauth-tool.ts` 380) to `@jini-ai/mcp/federation/tools` | B1 | B2, B4a, B5x | ~500 moved / +100; 3 h, ~170k | Tovu `external-mcp` operations contract tests; `assistant/__tests__/tool-registrations.contracts.test.ts` catalog list identical |
| B3b | **Hosted-MCP store + OAuth (N6).** Record-repo port, store conversion, OAuth/device service | B3a | B4a | ~2,100 moved / +200; 6 h, ~240k (**split** store vs OAuth if over budget) | Tovu `external-mcp` store/oauth tests (7,168 test lines exist); OM keeps its own store, so no OM switch here |
| B4a | **Connect, enable, provider_status, note (N4, N15).** `@jini-ai/agent-plugins/lifecycle/host-tools` + api-connections `connect.ts` | B1, B2 | B3a, B5x | ~1,100 / +200; 5 h, ~220k | Tovu `connect-tool`, `connect-skip`, `token-sign-in`, `enable-access.regression` tests (in plugins-anywhere's 328-reader group); OM: optional switch, see D5 |
| B4b | **Credentials (N7, N8).** `credential_save` router, `custom_credential_*` catalogs/handlers, store CRUD behind repo port | B2, **D1** | B3b | ~900 / +200; 5 h, ~220k | Tovu custom-credentials tests (7,987 lines); OM: new tests for egress refusal on admitted-plugin hosts and an exact card per non-GET |
| B5x | **Contribution parsers, one PR per owner package**: connections, mail-adapters (+provider-setup), deploy (targets, ops, configs), form-destinations, object-stores, login, consent. Each takes `filenames[]` + `readSetting` | B1 (for `readSetting` only) | each other (different packages) | 150-650 each; 1-3 h, ~80-150k each | Tovu's registry tests per kind unchanged; one Jini parse test per kind with both filenames |
| B6 | **OM executable-tool host + API connections + admin surfaces (N14)** for Google Workspace, using existing Jini `lifecycle/tools` and B5-connections | B1, B5-connections, D2 | B4b | OM +400; 5 h, ~200k | OM: Google Workspace tool from bundled digest registers; uploaded copy refused (`trusted-plugin-files.ts:116`) |
| B7 | Mail tools (N11) + email renderer (backlog row 3) | B4b, B5-mail | B8 | ~700; 4 h | Tovu mail-status tests; Resend in OM |
| B8 | Deploy ops (N13) | B4b, B5-deploy | B7 | ~1,000; 5 h | Tovu deploy-ops tests |
| B9-10 | Source control, static publish, backup, site profile (N9, N13, N16) | B8, a site-export port | — | 3,000+; several batches; **deferred** (rule of two: no OM consumer) | — |
| any | Small (N10, N15): ask-choice binding, `web_fetch_page`, `media_import_from_url` | B1 | anything | 100-300 each | per-tool contract tests |

Critical path: B0 (Higgsfield works in OM on the new Jini, unchanged) → B1 → B2 → B4a. About 4 agent-days to N1-N8. B5x and B3a fill the parallel lanes. **Higgsfield works in OM after B0 alone.** OM already maps `agent_plugin_connect` and `media_import_from_url` itself (`HANDOFF` "running implementation").

Collisions to serialize:
- Jini `agent-plugins/package.json` exports (B4a, B6).
- Tovu `tool-registrations.ts` files: one group per PR.
- OM `composition/index.ts` (B0, B1, B6).
- The Jini changeset/lockfile: integrator only.

## 5. Hot paths (frequency x size)

- **Boot seed:** once per boot per workspace x 34 plugins. One directory walk plus one hash each (J `lifecycle/seed-bundled.ts:36-38`), so a few MB hashed per boot (package is 7.0 MB on disk including tests). Superseded digests stay on disk (`bundled-digests.ts:48-54`): each release adds one copy of every changed plugin. plugins-anywhere changed all 34.
- **Trusted-package scan:** per contribution kind per roster refresh x installed plugins. Each scan reads the ledger, lists packages and reads one activation per shipping plugin (`trusted-plugin-files.ts:84-100`). 14 kinds x ~40 plugins means about 560 small reads per refresh. **It must stay per refresh, never per tool call.** B5 parsers keep the loader's call site.
- **Tool catalog:** per assistant turn x ~425 tool names, plus descriptions. Moving code must keep description bytes identical (Tovu messages port reproduces copy). The test is `tool-registrations.contracts.test.ts`.
- **Federated MCP call:** per tool call x one connection read plus at most one token refresh, leased (OM handoff "Credentials").
- **Credentialed request:** per call x a response bounded by Jini caps (`credentialed-request.ts:488`).
- **external-mcp store views:** per settings/list call x rows. Sealed-payload open per call is UNVERIFIED for cost.

## 6. Bundled digests and the plugins-anywhere payload change

- **Activations survive.**
  - Records are keyed by plugin id with `{enabled, origin}`, and hold no digest (J `lifecycle/activation.ts:68-70`).
  - Seeding never overwrites an existing decision (`seed-bundled.ts:36-38`).
  - The new digest installs alongside the old one, and the ledger is **merged** to name the new one (`bundled-digests.ts:151-187`).
  - Readers prefer the ledger's digest (`resolve-agent-plugin-refs.ts:150,263,285`), so the old "ambiguous, refuse" failure does not return.
- **Contributions survive.** The trust gate compares the installed digest to the ledger (`trusted-plugin-files.ts:24,116`). After the reseed, the new digest is the ledger's.
- **Hosted-MCP rows survive and are not refreshed.** A row already at the derived id is never re-saved (T `features/agent-plugins/federate-mcp.ts:500-503,550-556`). That is fine here, since plugins-anywhere changed metadata keys and not server URLs. It also means a future URL change would not propagate.
- **What does not move to the new digest:**
  - Operator-customized or uploaded copies under a bundled id keep their own digest and stay untrusted for contributions, as today.
  - Older installs that still carry `extensions.tovu` keep working through the alias (report).
- **Check before merge.** Run on a copy of a real 0.6.23-seeded Tovu workspace and of OM's Higgsfield workspace, with no live calls:
  1. The ledger names 34 new digests.
  2. `activations.json` is byte-identical.
  3. Every enabled plugin registers the same tools. Google Workspace agent tools pass the gate.
  4. No `poisonedPluginIds` or "refusing to guess" refusal.
  5. MCP rows are unchanged.
  6. Plugin memory is still readable. UNVERIFIED: `memory-tools.ts:24` carries `archiveDigest` in its identity, so check memory is not keyed by digest.
  7. Connect defaults and grants are not re-applied or lost (`apply-connect-defaults`, `grant-signed-in-defaults`).
  8. Customized legacy copies keep their capabilities (report, fixed bug 4).
  9. Disk growth is accepted, or `retire-bundled.ts` prunes it.

## 7. What proves it

1. **A real plugin in OM from Jini, no fork.** OM installs the published `@jini-ai/agent-plugins` Higgsfield payload. It has no `content/agent-plugins/higgsfield-media` (removed per the handoff). It has no copied Tovu code. The OM test compares installed bytes to the registry package and runs sign-in, card, generate, status and import with synthetic transports (`HANDOFF` "TESTS").
   - After B6: Google Workspace executable tools load in OM from the bundled digest, with the filename passed by OM.
   - Jini's "Another Studio" fake host already proves portable **loading** of all 34 (report item 5). The new proof is **running** them.
2. **Tovu behaves the same.** For each switched group:
   - Tovu's existing contract tests pass unedited.
   - The catalog test shows the same tool ids, descriptions and approval classes (`MCP_UI_REDEEMABLE_TOOL_IDS` from `tool-metadata`).
   - `ToolRegistry` duplicate-id throw at boot (J `core/src/tool-registry.ts:282,318`) proves no half-switch.
   - A seeded-workspace replay (§6) shows identical activations and cards.
3. **No vendor in core:** Jini `source-neutrality` check (report) and Tovu `no-vendor-in-core.boundary.test.ts` stay green.

## 8. Owner decisions (plain words, with recommendation)

1. **D1 Ad-spend sidestep through `custom_credential_make_request`.** The model can send raw requests with a saved key, so a saved ad-account key could spend money with no spend card. **Recommend:**
   - OM ships this tool only against a separate custom-key store, never plugin-sealed keys.
   - It refuses hosts that an admitted typed plugin owns.
   - It shows an exact card for every non-read request, with no "Always allow".
   - It ships after B4b, not before.
2. **D2 Uploaded plugins running executable tools.** Today only the build's own bundled digest may run code (`trusted-plugin-files.ts:24-26`, owner decision 2026-09-29). **Recommend:** keep it. Uploaded plugins get skills and hosted MCP only, until a process sandbox exists. Say so in OM's UI.
3. **D3 OM reading `extensions.jini`.** **Recommend yes:**
   - Amend COMMON §11 so that Jini plugins are read through Jini's parser (`extensions.jini`, legacy alias).
   - OM's own plugins keep `io.github.ainsep.openmarketing`.
   - B0 does exactly this.
4. **D4 Contribution filenames.** **Recommend:** keep the `tovu-*.json` names forever as accepted names, and add neutral aliases only when a host wants them. Renaming churns 34 digests again and breaks older hosts.
5. **D5 Two connect paths in OM.** OM has `integrations_oauth_start` and now an `agent_plugin_connect` alias. **Recommend:**
   - Keep one running path (OM's OAuth start) under both names until B4a.
   - Then retire the alias or switch to Jini's (COMMON §13).
6. **D6 Rule of two for deploy, source control and backup.** **Recommend:** defer B9-10 until OM needs publishing. Keep Tovu's code where it is.
7. **D7 Frozen `TOVU_*` wire names.** **Recommend:** keep them, and treat setting names as host-resolved keys (§3). No user changes anything.

## 9. Cuts, and the biggest way this goes wrong

- **Cut:**
  - Renaming the filenames or wire names.
  - A neutral route alias in the Cloudflare worker.
  - Moving `tool-registrations.ts` wiring files (they are Tovu wiring by design).
  - Any registry/framework layer over `defineProviderContribution`.
  - Deploy, source control, backup and static publish for now (B9-10).
  - `media_generate_asset`.
  - Rewriting skills: plugins-anywhere already uses capability wording plus Tovu overlays.
- **Biggest risk: a "move" that is really a rewrite, so Tovu's model sees different tool text or approvals.** Agents will "clean up" store/OAuth code (B3b, 2,100 lines) while moving it. The symptoms:
  - Descriptions drift.
  - Approval classes change.
  - Sealed rows fail to open for existing installs.
  - Users must reconnect.

  Guard against it:
  - Moves are file moves with port injection only. "Why" comments move with the code.
  - Tovu's tests stay unedited.
  - The catalog snapshot is byte-equal.
  - The seeded-workspace replay (§6) runs before every Tovu switch.
- **Second risk:** OM bumps Jini before B0. The overlay at `agent-plugin-overlay.ts:17` throws, and Higgsfield disappears. B0 must land with the pin bump in the same PR.
