# Which Tovu assistant tools should Jini export? (audit, 2026-11-06)

Read-only audit. No code changed, nothing built or run, nothing committed.

**What was read**
- Plugins: installed `@jini-ai/agent-plugins@0.6.23` in OM, scanned against 425 names from Tovu's tool metadata and registrations.
- Jini code: `origin/cloud/combine` (0.6.24), extracted to a scratch folder. All `packages/...` line numbers refer to that ref.
- Tovu: working tree on `localhost-1103`.
- OM: `om/cleanup-1025`, plus the trimmed Higgsfield brief at `d0eee769`.

**Depth is uneven.**
- Read closely: `agent_plugin_connect`, `credential_save`, project keys, `provider_status`, write-note, the MCP operations tools, Jini's search tools, OM's card and store.
- Header, imports and deps only: deployment, DNS, source control, backup, site, mail, media. Sizes and port lists for these are estimates.

## 1. Your background facts

These check out:
- `createTokenRefresher`: `packages/oauth/src/refresh.ts:48`
- `registerOAuthClientDynamically`: `packages/oauth/src/registration.ts:49`
- Bearer supplier: `packages/mcp/src/federation/adapter.http.ts:124`, used at `:335`
- `reload.ts` exists
- `resolveAgentPluginIdentityNamespace`: `packages/agent-plugins/src/core/identity-namespace.ts:7`. **Caveat:** an explicit namespace wins, so it doesn't help OM while OM passes its own.

`om/cloud-higgsfield-1106` was not on `ainsep`. `om/cloud-round-1106` and `om/cloud-small-1106` were; I read only the brief and the Tovu reference copy from the first.

## 2. Corrections to the list

**False matches**
- `created_at`, `updated_at`, `workspace_id` are data fields.
- `media_generate_asset` is not a dependency. Higgsfield mentions it only to forbid substituting it (`higgsfield-media/skills/higgsfield-media/SKILL.md:306`, `references/failure-modes.md:39`).

**Missing from the list**
- `external_mcp_list` (Higgsfield `plugin.json:104`)
- `custom_credential_list` (fly)
- `external_mcp_oauth_poll_device` (companion of `oauth_connect`; no plugin names it)
- `search_status`, `search_set_provider` (meilisearch)
- `search_agent_plugin_local` (fly, and named in connect's description)
- `observability_send_test_error` (sentry, opentelemetry)
- `skills_install` (github)
- `search_components`, `describe_component` (both chart plugins)
- Wildcards: `dns_*` (resend), `custom_credential_*`, `deployment_ops_*`, `source_control_*`
- Generated names: `agent_plugin_<id>`, `mcp__<server>__*`
- `site-import` names no tools by design ("Use the host's existing tools... The host guidance maps each job"). This is the model to copy.

**Weaker than the list implies**
- `web_fetch_page`, `dns_*` (all but resend's wildcard) and `domain_tls_status` are used only by `wordpress` references.
- `fetch_live_url` is used only by railway, as a final check.
- `site_get_profile` is optional: `site-compliance/SKILL.md:153` says to carry on if it's absent.

## 3. Host contributions (not tools, and the real blockers)

| Contribution file | Used by | Jini has | Tovu host today | OM |
|---|---|---|---|---|
| `tovu-agent-tools.json` | google-workspace | `agent-plugins/src/lifecycle/tools/*` | `features/agent-plugins/executable-tools/` (register 195, capabilities 174, approval 69) | none |
| `tovu-connections.json` | google-workspace | `integrations/src/api-connections/*` | `features/api-connections/` (about 1,740) | none; OM has its own OAuth |
| `tovu-admin-surfaces.json` | google-workspace | `agent-plugins/src/admin-surfaces/*` | `features/agent-plugins/admin-surfaces/` | none |
| `tovu-form-destinations.json` | google-workspace, cloudflare | no loader found | `features/form-destinations/` | none |
| `tovu-mail-adapters.json` | resend | `platform/src/mail/*` engine, no file loader | `features/agent-plugins/mail-adapter-registry.ts` (331), `mail-provider-setup.ts` (marked "Jini candidate" on line 1) | `mailAdapters` in OM's own namespace |
| `tovu-deploy-ops.json` | fly, github, railway, render | no loader found | `features/deployments/deploy-ops/registry.ts` (164) | none |
| `tovu-deploy-targets.json` | cloudflare, netlify, vercel, github-pages, s3 | `devops/src/deploy/*` seam | `features/deployments/deploy-targets/` | none |
| `tovu-deploy-configs.json` | fly, railway, render | no | `features/deployments/deploy-config-registry.ts` (260) | none |
| `tovu-source-control.json` | github | `devops/src/source-control/*` | `features/source-control/provider-registry.ts` (314) | none |
| `tovu-credential-schemes.json` | fly | `parseCredentialSchemesFile` in `integrations/credentialed-http` | `features/agent-plugins/auth-schemes.ts` (123) | none |
| `tovu-search-providers.json` | meilisearch | `search/src/contribution.ts` | `search-provider-registry.ts` (53) | none |
| `tovu-object-stores.json`, `tovu-login-providers.json`, `tovu-consent.json` | s3, vercel; google-login; cloudflare, netlify, vercel | object stores and login: no loader found; consent: not checked | Tovu features | none |

`packages/agent-plugins/src/lifecycle/trusted-plugin-files.ts` is the shared gate. Its comments name Tovu paths, but the code looks generic as far as I read.

## 4. Tool table

Sizes are Tovu lines likely to move or be rewritten. Tovu paths are under `apps/website/src/`.

| Tool | Tovu location | Already in Jini | Tovu dependencies, as possible ports | Plugins and use | Verdict, size |
|---|---|---|---|---|---|
| `agent_plugin_connect` | `features/agent-plugins/connect-tool.ts:64`, run `:362`; `tool-registrations.ts:1006`; ports `service-ports.ts` | OAuth, api-connections, `buildOutcomeSurface`, surface exchanges | Already has ports. Must inject `process.env.TOVU_PUBLIC_URL` (`:93`), `listInstalledPlugins`, `Date.now`, "Tovu" strings | composio, higgsfield-media, resend, supabase: required | PORTS NEEDED, medium, 700 |
| `plugins_set_enabled` | `features/plugin-runtime/tool-registrations.ts:221,:233`; `features/agent-plugins/set-enabled.ts` | `agent-plugins/src/lifecycle/set-enabled.ts` | Line: Agent Plugin branch generic; `.tovu-plugin` family and DDL hook stay | composio, higgsfield (manual path), posthog, sentry, opentelemetry: required | SPLIT, medium, 250 |
| `provider_status` | `features/plugin-runtime/provider-status-tool.ts` | no | Already `list` + `authorize` ports | posthog, sentry, opentelemetry: required | READY, small, 70 |
| `agent_plugin_write_note` | `features/agent-plugins/write-note-tool.ts` | persistent-state limits | Layout, memory | higgsfield: optional | READY, small, 50 |
| `project_key_use` | `features/project-keys/tools.ts` | no | `ProjectKeysPort`; Tovu multi-site concept | posthog, sentry, opentelemetry: conditional | PORTS NEEDED, small, 40 |
| `site_restart` | same file | core approval | `DevRestartPort`; null means no card | same three: conditional | PORTS NEEDED, small, 25 |
| `credential_save` | `features/custom-credentials/credential-save-tool.ts` | `ui/mcp-ui/secret-card` | Line: router and validation generic; seven kinds become a host map | 15+ plugins: required | SPLIT, medium, 185 + cards 400 |
| `custom_credential_verify` | `custom-credentials/agent-tools.ts`, `tool-registrations.ts` | `integrations/credentialed-http` probe | Repo, sealer, audit, schemes | fly, github, railway: required | PORTS NEEDED, medium (group) |
| `custom_credential_make_request` | same | request and redaction (578) | Same; Tovu wrapper 768 mostly audit and diagnostics | fly, github: required | PORTS NEEDED, medium (safety flag) |
| `custom_credential_set_username` | same | no | Same store | github: mention | PORTS NEEDED, small |
| `custom_credential_list` (added) | same | no | Same store | fly: required | PORTS NEEDED, small |
| `custom_credential_write_files` | same; `write-files-validation.ts` 243 | `devops/source-control/repository-*` | Line: validation generic; plan and commit from plugin's provider | github: required | SPLIT, medium, 400 |
| `external_mcp_save` | `features/external-mcp/agent-tools.ts`, `tool-registrations.ts`, `save-form.ts` | federation config, secret card | Store (1,725) and repo are Tovu; form moves, store is a port | higgsfield: fallback; `toolKeywords` | PORTS NEEDED, medium, 500 |
| `external_mcp_list` (added) | same | no | Store views | higgsfield: `toolKeywords` | PORTS NEEDED, small |
| `external_mcp_oauth_connect` | same; `external-mcp-oauth.ts` (1,171) | `@jini-ai/oauth` covers grants, PKCE, refresh | Row store, sealed state, public origin. Generic join worth moving as a federation helper | higgsfield: fallback | PORTS NEEDED, large, 800 |
| `external_mcp_oauth_poll_device` (added) | same | device code in oauth | Same | none | PORTS NEEDED, small |
| `external_mcp_probe_connection` | `features/external-mcp/operations-tools.ts` | transports | `ExternalMcpOperations` already a port; limiter | higgsfield: required | READY, small, 60 |
| `external_mcp_get_admissions` | same | `federation/trust.ts`, `refusal-notice.ts` | Same port | higgsfield: required for diagnosis | READY, small, 40 |
| `external_mcp_reauth_prompt` | `assistant/external-mcp-reauth-tool.ts` (380) | `buildConfirmationSurface`, `askOnce` | Settings deep link, status read | composio, higgsfield, supabase: required on expiry | PORTS NEEDED, small-medium, 300 |
| `media_import_from_url` | `features/media-import/tool-registrations.ts:56` (407) | `cms/src/media/import/fetch-image.ts:111`, media service | Blob, repo, rendition, content-type ports; guarded client; site-files branch stays out | higgsfield, s3: required | PORTS NEEDED, medium, 300 |
| `media_generate_asset` | `features/media-generation/tool-registrations.ts` (434) | `integrations/media-providers` | Not read closely | none (forbidden mention) | PORTS NEEDED, low priority, medium |
| `system_get_mail_status` | `features/mail-status/tool-registrations.ts:18` | `platform/src/mail/*` | `mailStatus` | resend: required | PORTS NEEDED, small |
| `mail_set_provider` | same `:88` | same | `MailProviderControl` | resend: required | PORTS NEEDED, small |
| `mail_send_test` | same `:107`, `test-send.ts` 253 | mailer, rate limit | Limiter, sender identity, user repo | resend: required | PORTS NEEDED, medium, 300 |
| `deployment_get_static_publish_capabilities` | `features/deployments/publish-agent-tools.ts` (1,194) | deploy seam, `static-export` | Line: capability read generic over target registry; credentials and export behind ports | cloudflare, netlify, vercel, github-pages, s3, wordpress: required | SPLIT, large (group 3,000+) |
| `deployment_preview_static_publish` | same | same | Same + site export, history | same | SPLIT, large |
| `deployment_execute_static_publish` | same; `static-publish/*` | `deploy/tool.ts:25` is a different, deny-by-default tool | Imports gated-mutations gateway and consent service, both Tovu | same | SPLIT, large |
| `deployment_ops_deploy` | `features/deployments/deploy-ops/tool-registrations.ts`, `run-ops.ts` | request layer | Registry loader, credential repo, sealer, history, locale | fly, github, railway, render: required | PORTS NEEDED, medium (group 1,000) |
| `deployment_ops_wait`, `_logs`, `_list_targets`, `_status`, `_list_secrets`, `_unset_secret` | same; `secrets.ts` | same | Same | same (subset per plugin) | PORTS NEEDED, in group |
| `deployment_ops_set_secret` | same; `typed-secret-card.ts`, `secrets.ts` | secret card | Line: typed value generic; site-key source is Tovu (`readSiteKey`, `SITE_KEY_MANAGE_PERMISSION`) | fly, railway: required | SPLIT, in group |
| `dns_plan`, `dns_instructions`, `dns_verify` | `features/domain-dns/dns-tools.ts`, `dns-changes.ts` | `devops/src/dns/*` kernel | Saved-requirements repo, mail requirements. No DNS writes in v1 | wordpress: required; resend: wildcard | PORTS NEEDED, medium, 500 together |
| `domain_tls_status` | `features/domain-dns/tools.ts` | `diagnostics/domain-dns` | Little | wordpress: required | PORTS NEEDED, small |
| `site_get_profile` | `features/site-inspection/tool-registrations.ts:66,:138`; `site-profile.ts` 664 | no | Line: collector generic (177); sections from a host registry port | site-compliance: optional | SPLIT, medium, 300 |
| `site_collect_page_evidence` | `features/site-evidence/*` | `diagnostics/src/web-evidence/*` owns the logic | Origin registry, browser factory, redaction | site-compliance: required for that job | PORTS NEEDED, small-medium, 250 |
| `site_backup_plan`, `site_backup_push` | `features/site-backup/tool-registrations.ts:105,:113`, `backup-service.ts`, `sources.ts` 714 | only `buildAuthorizationHeader` | Line: plan store, push engine, tool generic; sources are Tovu. `features/recovery` only points here | github: required for that job | SPLIT, large, 1,500 |
| `fetch_live_url` | `features/site-inspection/tool-registrations.ts:76,:164`; `live-url.ts` | guarded HTTP | Live origin port | railway: optional | PORTS NEEDED, small, 200 |
| `web_fetch_page` | `features/web/*` (thin) | `platform/src/web/web-page.ts` | Limiter, permission | wordpress: required for those guides | READY, small, 100 |
| `source_control_get_capabilities` | `features/source-control/tool-registrations.ts` | `devops/src/source-control/*` | Credential repo, provider loader | github: required | PORTS NEEDED, small |
| `source_control_execute_commit` | same; `commit-site.ts` 539, `store.ts` 542 | `source-control/commit.ts`, kit | Line: orchestration generic; `exportSiteBound` and landing page are host | github: required for that job | SPLIT, large, 1,200 |
| `assistant_ask_choice` | `assistant/ask-choice-tool.ts` (454, adapter) | **`mcp/src/tools/ask-choice/` already exported** | Host binds presentation; Tovu also feeds mid-run chat | supabase: required | READY, small, OM binding about 100 |
| `search_status`, `search_set_provider` (added) | `server/runtime/composition/site-search-tools.ts` | **`search/src/tools.ts` already exported** | Search runtime; OM has none | meilisearch | ALREADY EXPORTED |
| `search_agent_plugin_local` (added) | `features/agent-plugins/tool-registrations.ts` | `lifecycle/search.ts` (230) | Not read | fly; connect's description | Provisional: PORTS NEEDED, small |
| `observability_send_test_error` (added) | `features/observability/tool-registrations.ts` | not checked | Not read | sentry, opentelemetry | Not assessed |
| `skills_install` (added) | metadata `skills.ts` | `agentic/skills/install`, used by OM | Not read | github: mention | Not assessed |
| `search_components`, `describe_component` (added) | `assistant/component-catalog-tool.ts` | not checked | Not read | charts-echarts, charts-recharts: required | Not assessed |

## 5. Safety rules and OM conflicts

**Must survive the move**
- Model input carries non-secret metadata only. `credential_save` and `external_mcp_*` refuse unexpected keys in the handler, because schema `additionalProperties` is only descriptive.
- Secrets reach a parked, principal-bound exchange and never the chat. OM's route already binds `principalId: scope.ownerId` (`apps/server/src/inbound/frontend.ts:288`).
- Permission is rechecked before each effect. `site_restart` checks again after the card.
- Egress: guarded client, per-tool policies (HTTPS only, hop and size bounds), credential host binding, redaction, no token in results.
- Connect returns only status and an opaque `connectionRef`.
- Remote hints can only reduce trust, and an admitted connection stays frozen (`federation/trust.ts`, `reload.ts`).
- Enabling a plugin is an escalation; disabling is not.
- Tool risk stays derived, not self-declared (`derivedRisk`, `core/src/registration-kit.ts`).

**Conflicts with OM**

| Rule | Conflict | Proposed handling |
|---|---|---|
| COMMON §10 one approval rule | Tovu runs class `edit` without a card (`custom_credential_write_files`, `media_import_from_url`, `agent_plugin_connect`). OM cards every non-read call. Vocabularies differ: `publish`, `replace-secret`, `escalation` against `read/write/destructive/spend/generation/internal`. | Jini ships effect facts only. Each host maps them. Tovu keeps `tool-metadata`, as `site-search-tools.ts` does with `withToolMetadata`. |
| §10 double cards | A tool's own card plus OM's dispatcher card asks twice. `om-tools.ts:444` special-cases one tool by name. | Generalize `humanInteraction`. I saw only that line. |
| **§10 ad spend** | `custom_credential_make_request` lets the model POST through a saved credential. If it reaches an ad-platform credential it sidesteps per-call spend confirmation. | In OM, bind it to a separate custom-credential store, never plugin-sealed rows. Refuse hosts owned by admitted typed plugins. Exact card on every non-GET, no Always allow. **Owner decision.** |
| §11 namespace | §11 fixes `io.github.ainsep.openmarketing`; Jini wants `extensions.jini`. | Owner amendment: OM reads `jini` for Jini plugins, its own key for its own. |
| Card vocabulary | Tovu `saveKind`: `api`, `publish-host`, `source-control`, `agent-plugin-token`, `oauth`, `provider-settings`. OM (`packages/contracts/src/addons/index.ts:183`) differs: `oauth`, `oauth-client`, `api-key`, `app-credentials`, `plugin-secret` and others. | One Jini card contract with a mapping. OM's card file says "Replace when Jini ui/mcp-ui/credential-card ships"; I found no such module. |
| §3 DI, B7 clock | `process.env`, `Date.now`, `setTimeout` in handlers; Tovu-only `@tovu/contracts/secret-redaction`. | Clean up during the move, behind ports. |
| §13 retire duplicates | `agent_plugin_connect` overlaps OM's `integrations_oauth_start`, `integrations_request_connection`. | Pick one running path and retire the other. |
| No vendors in core | Tool names are clean. Copy and comments name vendors and "Tovu". | Messages port (Jini has `defaultFederationMessages`). |
| OM no-login | Tools assume `ctx.principal.id` and Tovu's `admin.*` permissions. | `requirePermission` port bound to owner scope. No login is added. A vendor sign-in is a connection, not an OM login. |
| OM plugins unrestricted | Jini only admits executable tools from a **bundled digest** (`lifecycle/tools/README.md`). Tovu's own note says third-party executable plugins need a process sandbox. | Uploaded plugins can't use this route today. Tell the owner rather than loosen the gate. |
| Rule of two | Deployment, backup, source control have no OM consumer yet. | Covered by the owner's decision; say so in each brief. |

**What OM already has, and what's missing**
- **Connecting:** `integrations_oauth_start`, `integrations_oauth_status`, `integrations_request_connection`, `addons_set_enabled`, `integrations_plugin_secret_status`. No connect tool that waits on a sign-in card.
- **Hosted MCP:** `createExternalMcpStore`, `bindAddonFederationSessions`, `integrations.access`. Different row shape, and no probe, admissions or reauth tools.
- **Credentials:** sealed store in `@open-marketing/credentials`, OAuth via `@jini-ai/oauth`. No custom-credential store and no credentialed-request tool.
- **Media:** `om_media_import` requires `expectedDigest`; the Higgsfield build makes it optional.
- **Mail:** `om_mail_provider_get`, `om_mail_provider_set`, `@jini-ai/platform/mail`. Mail test send not found in what I read.
- **Missing entirely:** deployment, DNS, static export, source control, backup, ask-choice, web fetch, the executable-tool host, API connections.

## 6. Proposed Jini shape

Copy `@jini-ai/search/tools` and don't build a framework.

One `./tools` subpath in the package that owns the logic, each exporting `catalog`, `derivedRisk`, `build<X>ToolRegistrations(required, optional?)`.

| Group | Subpath |
|---|---|
| Connect, enable, note, provider status | `@jini-ai/agent-plugins/lifecycle/host-tools` |
| Hosted MCP | `@jini-ai/mcp/federation/tools` |
| Credentials | `@jini-ai/integrations/credentialed-http/tools` |
| Media import | `@jini-ai/cms/media/import/tools` |
| Mail | `@jini-ai/platform/mail/tools` |
| Deployment, DNS, source control | `@jini-ai/devops/{deploy,dns,source-control}/tools` |
| Evidence, page fetch | `@jini-ai/diagnostics/web-evidence/tools`, `@jini-ai/platform/web/tools` |

- **Shared ports, named as in search:** `requirePermission`, `askHuman` (approval card), `collectSecret` (wraps `defineSecretCardTool`), `messages`, `clock`, guarded HTTP client.
- **Storage ports per group:** connection store, credential store, plugin catalog, public origin, roster reload.
- **Card transport stays injected,** so packages don't import each other (`search/src/tools.ts` header states the same rule).
- **Registration in Tovu:** existing `ToolContributor` plus `withToolMetadata`.
- **Registration in OM:** one adapter from `ToolRegistration` to `OmToolDefinition`, about 100 lines. `integration-connection-card.ts` already calls a Jini handler this way, with a hand-built context and `emitSurface`.
- **Contribution loaders** move to their owner package, with the filename chosen by the host, as `defineAgentPluginToolContribution({ filename })` already does.

## 7. Order, overlaps, Tovu risk

**Order**
1. **Prerequisites.** Manifest namespace, card contract, OM adapter. Blocks everything. The `extensions.jini` job belongs here.
2. **Connect and MCP diagnostics.** `agent_plugin_connect`, probe, admissions, reauth, then the OAuth helper. Serves Higgsfield (Jini's copy), Resend, Supabase, Composio.
3. **Credentials.** `credential_save` router first, then `custom_credential_*` after the spend decision. Needed by Resend and by steps 6-8.
4. **Mail** (3 tools + mail adapter loader) for Resend, then **DNS** for Resend's domain step.
5. **Executable-tool host + API connections + admin surfaces** in OM, for Google Workspace. Needs step 2's API branch. Parallel with 3 and 4. OM must supply its own Google OAuth client; the manifest names `TOVU_GOOGLE_WORKSPACE_OAUTH_*` env vars, though `byoClient` is true.
6. **Deploy ops** (needs 3).
7. **Source control and static publish** (need 3 + a site-export port). OM has no static export yet.
8. **Backup and `site_get_profile`** (need 7's provider work).

Small and independent, any time: ask-choice binding, `web_fetch_page`, `media_import_from_url`, `provider_status`, `agent_plugin_write_note`.

**Overlap with `extensions.jini` and the skill rewrite**
- Same job, so do it first, as one. It covers more than `plugin.json`: 14 `tovu-*.json` filenames, `tovuAuthMode`-style keys, `author: "Tovu"`, env var names, Tovu paths in comments.
- Don't rewrite skills to drop tool names if the tools are being exported under the same names. Pick one rule: the portable skill states the capability, and a host overlay maps it to a tool name. Tovu already has this (`content/agent-plugin-overlays/<id>/GUIDANCE.md`), and `site-import` is written that way. OM would need its own overlays, which is what lets `agent_plugin_connect` and `integrations_oauth_start` coexist.
- Changing a plugin's bytes changes its digest. Digests decide bundled trust (`bundled-digests.ts`), so check Tovu's seeded activations before releasing.

**Keeping Tovu safe (additive only)**
- Jini adds new subpaths and changes no existing export. Tovu keeps its own tools on its current pin through the release, then switches one group at a time behind its contract tests.
- `ToolRegistry` throws on duplicate ids (`core/src/tool-registry.ts:241`), so a half-switched group fails at boot, which is loud but safe.
- Tovu's messages port should reproduce today's copy exactly, since descriptions steer the model.
- Watch: approval class drift (`MCP_UI_REDEEMABLE_TOOL_IDS` derives from `tool-metadata`), the catalog list in `assistant/__tests__/tool-registrations.contracts.test.ts`, digest changes, extension-key compatibility for existing installs.
- The Tovu tree has 1 modified and 638 untracked files; I didn't look at what they are. Tovu also has a recorded backlog (`.cloud-coord/round2-progress.md`, "Jini extraction backlog"); merge these two lists.

## 8. Not verified

- Nothing was executed. Every statement is from reading code.
- Not read at all: `search_agent_plugin_local`, `observability_send_test_error`, `skills_install`, `search_components`, `describe_component`.
- Not read past header, imports and deps: `publish-agent-tools.ts`, `static-publish/*`, `site-backup/push-engine`, `commit-site.ts`, `external-mcp-store.ts`, and custom-credentials `tool-registrations.ts` beyond its outline.
- How Google Workspace starts sign-in from chat. Its skill files name no host tool, so I infer connect's API branch or its connection panel.
- Whether `` `ask` `` in the posthog, sentry and opentelemetry skills is a tool or a result field.
- Whether Jini's MCP parser accepts the `tovu*` server keys under another namespace. OM passes `extensionNamespace`; I didn't trace the key names.
- Whether Jini's package layering allows each proposed subpath.
- Tovu's Jini version pin (the path I tried was wrong).
- OM mail test send: not found in what I read, but not searched exhaustively.
- OM consent interaction with static publish: inferred from imports only.
- Higgsfield build branch: not pushed when checked, so its code is unseen. Those facts come from its brief.
- "About 7 skill files": I didn't count. Tool-naming plugins number about 22 by the scan, so the figure may be higher depending on the rule chosen.
- The ad-spend bypass in `make_request` is reasoned from the code shape, not tested.