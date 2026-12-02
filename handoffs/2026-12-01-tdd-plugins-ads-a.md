# Plugins Ads A TDD report

Base `81dff709` on `origin/om/overnight-1130`. Work branch `om/tdd-plugins-ads-a-1201`.

## Changed files

Added 119 tests in 40 new `*.tdd-1201.test.ts` files across the six plugins. Target selection used direct imports from baseline tests and their fixtures across the repository. Public-barrel imports provided substantial baseline coverage. Git verified that production source and manifest bytes match the base. The frozen lockfile SHA-256 is `335aa62119d355fe0b6cec69b2015afb379403304acc4f9b099b270842acb716`.

## Suite and coverage results

The escalated Git fetch resolved the requested base. The frozen install and recursive package and feature build passed with Node 24.2.0 and pnpm 10.24.0. Vitest 3.2.4 ran each plugin from its own directory.

```sh
npx vitest run io.github.ainsep.openmarketing/tests --maxWorkers=2
npx vitest run io.github.ainsep.openmarketing/tests --maxWorkers=2 --coverage \
  --coverage.reportOnFailure --coverage.include='io.github.ainsep.openmarketing/src/**' \
  --coverage.reporter=text --coverage.reporter=json-summary
```

| Plugin | Baseline pass / fail | Final pass / fail | New tests | Plugin lines | Plugin branches |
| --- | ---: | ---: | ---: | ---: | ---: |
| LinkedIn | 302 / 3 | 318 / 3 | 16 | 99.68% → 99.78% | 89.20% → 90.10% |
| TikTok | 328 / 2 | 344 / 2 | 16 | 98.94% → 99.04% | 88.53% → 88.72% |
| Microsoft | 171 / 0 | 193 / 0 | 22 | 99.38% → 99.48% | 85.17% → 86.38% |
| Reddit | 113 / 0 | 140 / 0 | 27 | 99.75% → 99.75% | 89.33% → 90.22% |
| Snapchat | 144 / 0 | 164 / 0 | 20 | 99.51% → 99.51% | 84.37% → 85.17% |
| Pinterest | 174 / 0 | 192 / 0 | 18 | 99.52% → 99.52% | 85.96% → 86.75% |

The three LinkedIn and two TikTok existing manifest failures occur in both runs. Their strict extension schemas reject the already present `displayName` key. The same final counts were observed with and without coverage.

## Outcome matrix, coverage and mutation evidence by source file

Each row records the scenario and expected outcome, the corresponding test, and the selected one-line mutation. Each mutation ran against its named test in isolation. Vitest reported that exact test as failed before the original bytes were restored. For an expected-failure test, the temporary bug correction made its assertion pass and Vitest reported the unexpected pass as RED.

### LinkedIn

#### `campaign-deployment.ts`

Lines 98.59% (140/142) → 99.29% (141/142). Branches 76.59% (72/94) → 82.35% (84/102). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **returns an unknown draft when the durable checkpoint throws**. Given valid currency/plan + exception appending dispatch intent -> unknown draft with no candidate IDs.
  `campaign-deployment.ts:135` `catch { return false; }` → `catch { return true; }`. **RED** (`expected [ { …(2) }, { …(2) } ] to deeply equal [ Array(1) ]`).
- **rejects the plan if its budget currency differs from live metadata**. Given a USD draft + live EUR account -> invalid before any checkpoint or write.
  `campaign-deployment.ts:121` `if (requests.some(request => !request.ok))` → `if (requests.every(request => !request.ok))`. **RED** (`expected { ok: true, value: { …(5) } } to deeply equal { ok: false, error: { …(3) } }`).
- **refuses reconciliation under a different connection before getting metadata**. Given matching account and scope + wrong connection on saved launch -> forbidden without credentials.
  `campaign-deployment.ts:174` `input.connectionId === binding.connectionId && ` → (deleted). **RED** (`expected { ok: true, value: { …(5) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `campaign-translation.ts`

Lines 100.00% (8/8) → 100.00% (8/8). Branches 100.00% (7/7) → 100.00% (8/8). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **refuses a second creative as an unsupported launch shape**. Given country-only traffic + two creatives -> one-existing-post refusal.
  `campaign-translation.ts:26` `campaign.ads.length !== 1` → `campaign.ads.length < 1`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **refuses an unverified destination without dereferencing metadata**. Given supported traffic shape + unavailable independent URL evidence -> destination refusal.
  `campaign-translation.ts:27` `return invalid({ message: "LinkedIn existing post metadata` → `void required.resolved; return invalid({ message: "LinkedIn existing post metadata`. **RED** (`Error: Must not use unverified evidence`).

#### `capabilities.ts`

Lines 99.50% (203/204) → 99.50% (203/204). Branches 85.54% (142/166) → 86.30% (145/168). [capabilities.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/capabilities.tdd-1201.test.ts)

- **requires an unambiguous RUNNABLE state for configured ACTIVE**. Given same ACTIVE campaign over separate reads + mixed then single RUNNABLE -> unknown then active.
  `capabilities.ts:210` `item.servingStatuses?.length === 1` → `(item.servingStatuses?.length ?? 0) >= 1`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **maps canonical spend to LinkedIn local-currency cost**. Given account/campaign reports + canonical spend -> LinkedIn costInLocalCurrency for both grains.
  `capabilities.ts:17` `vendorField: "costInLocalCurrency"` → `vendorField: "conversionValueInLocalCurrency"`. **RED** (`expected [ …(2) ] to deeply equal [ 'costInLocalCurrency', …(1) ]`).

#### `capi.ts`

Lines 100.00% (115/115) → 100.00% (115/115). Branches 95.23% (80/84) → 95.34% (82/86). [capi.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/capi.tdd-1201.test.ts)

- **rejects an event-purpose mismatch even when its grant matches**. Given valid grant for measurement + event with a different purpose -> forbidden before credential lookup.
  `capi.ts:140` ` && event.purpose === configuration.purpose` → (deleted). **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **leaves delivery status unknown on reconciliation without provider effects**. Given a valid historical delivery + no provider lookup API -> status unknown without dispatch.
  `capi.ts:98` `return prepared.ok ? unknown() : prepared;` → `return prepared.ok ? { ok: true, value: { status: "delivered" } } : prepared;`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).

#### `reporting.ts`

Lines 100.00% (37/37) → 100.00% (37/37). Branches 97.05% (33/34) → 97.29% (36/37). [reporting.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/reporting.tdd-1201.test.ts)

- **converts seeded exclusive end dates into inclusive UTC dates**. Given seeded half-open UTC ranges spanning months -> inclusive provider dates.
  `reporting.ts:42` `command.window.end - dayMs` → `command.window.end`. **RED** (`expected '(year:2027,month:7,day:22))' to be '(year:2027,month:7,day:21))' // Object.is equality`).
- **encodes only the requested campaign URNs under the bound account**. Given campaign pivot and explicit IDs -> corresponding sponsoredCampaign URNs in the wire query.
  `reporting.ts:44` `"urn:li:sponsoredCampaign:" + id` → `"urn:li:sponsoredAccount:" + id`. **RED** (`expected { …(4) } to deeply equal { …(4) }`).
- **rejects a negative or non-integer retrieval instant**. Given a valid analytics page + invalid retrieval time -> protocol mismatch.
  `reporting.ts:60` `!Number.isSafeInteger(required.retrievedAt) || required.retrievedAt < 0` → `!Number.isFinite(required.retrievedAt)`. **RED** (`expected { ok: true, value: { …(8) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects a month-rounded provider row outside the requested window**. Given a one-day request + provider returns an added day -> no partially projected rows.
  `reporting.ts:63` `item.window.end > required.command.window.end` → `false`. **RED** (`expected { ok: true, value: { …(8) } } to deeply equal { ok: false, error: { …(3) } }`).
- **keeps exact spend and the bound report currency**. Given valid account row with precise decimal + JPY binding -> unchanged spend and currency.
  `reporting.ts:61` `spend: item.costInLocalCurrency` → `spend: String(Number(item.costInLocalCurrency))`. **RED** (`expected { ok: true, value: { …(8) } } to deeply equal { ok: true, value: { …(8) } }`).
- **labels an empty response as unconfirmed access**. Given valid report + no provider rows -> no_data_access_unconfirmed.
  `reporting.ts:65` `rows.length ? "reported" : "no_data_access_unconfirmed"` → `"reported"`. **RED** (`expected { availability: 'reported', rows: [] } to deeply equal { …(2) }`).

#### `wire.ts`

Lines — (0/0) → — (0/0). Branches 100.00% (1/1) → 100.00% (1/1). V8 reports a synthetic module branch for this type-only source. [wire.tdd-1201.test.ts](../content/agent-plugins/linkedin-ads/io.github.ainsep.openmarketing/tests/wire.tdd-1201.test.ts)

- **provides a body-free read request through the LinkedIn wire contract**. Given an account report + existing wire contract -> GET/FINDER with query parameters and no body.
  `reporting.ts:45` `method: "GET", restliMethod: "FINDER"` → `method: "GET", restliMethod: "BATCH_GET"`. **RED** (`expected { …(3) } to deeply equal { method: 'GET', …(2) }`).
- **Static contract check**. `wire.ts:4` `readonly method: "GET" | "POST" | "PUT";` → `readonly method: "GET" | "POST";`. **RED** (TypeScript TS2344 at the `expectTypeOf` assertion).

### TikTok

#### `adapter.ts`

Lines 98.71% (154/156) → 98.71% (154/156). Branches 85.49% (112/131) → 85.49% (112/131). [adapter.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts)

- **keeps the reviewed campaign list for a matching halt**. Given a halt permit with two exact campaign IDs -> DISABLE command preserves both in reviewed order.
  `adapter.ts:107` `campaignIds: required.request.entityIds` → `campaignIds: required.request.entityIds.slice().reverse()`. **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: true, value: { …(2) } }`).
- **rejects a halt whose approved arguments were changed**. Given valid exact halt permit + different campaign ID -> conflict.
  `adapter.ts:110` `!== argumentsDigest` → `=== argumentsDigest`. **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects a halt pinned to a different deployment digest**. Given matching scope/account/route + different plugin digest -> forbidden.
  `adapter.ts:116` ` && request.pluginDigest === binding.pluginDigest` → (deleted). **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: false, error: { …(3) } }`).
- **preserves the adapter account binding while a read is in flight**. Given first read waiting at gateway + caller changes original account binding -> both reads use original account.
  `adapter.ts:33` `binding: structuredClone(required.binding)` → `binding: required.binding`. **RED** (`expected false to deeply equal { code: +0, …(1) }`).

#### `campaign-deployment.ts`

Lines 98.30% (116/118) → 99.15% (117/118). Branches 87.35% (76/87) → 89.36% (84/94). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **refuses one-cent daily budget drift across the hierarchy**. Given valid group and campaign drafts + different daily budgets -> plan rejected.
  `campaign-deployment.ts:33` `required.campaign.budget === required.adgroup.budget` → `required.campaign.budget >= required.adgroup.budget`. **RED** (`expected true to be false // Object.is equality`).
- **stops before egress when the checkpoint store throws**. Given valid plan + failed durable checkpoint -> unknown paused receipt without any candidate IDs.
  `campaign-deployment.ts:148` `catch { return false; }` → `catch { return true; }`. **RED** (`expected [ Array(1) ] to deeply equal []`).
- **preserves saved child references when readback lacks the parent ID**. Given stored group ID without its campaign -> unknown without provider discovery.
  `campaign-deployment.ts:101` `if (!id) return failure({ code: "protocol_mismatch", message: "TikTok saved ID missing" });` → `if (!id) return { ok: true, value: {} };`. **RED** (`expected { ok: true, value: { …(5) } } to deeply equal { ok: true, value: { …(5) } }`).

#### `campaign-translation.ts`

Lines 100.00% (47/47) → 100.00% (47/47). Branches 97.43% (38/39) → 97.43% (38/39). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **translates seeded USD cents into the exact campaign and group amounts**. Given seeded representable USD minor units -> equal reviewed major-unit amounts for both levels.
  `campaign-translation.ts:36` `target.dailyBudget.minorUnits / 100` → `target.dailyBudget.minorUnits / 1000`. **RED** (`expected false to deeply equal [ 3824.98, 3824.98 ]`).
- **keeps intent country order when resolved metadata arrives in reverse**. Given country intent CA then US + mapping US then CA -> CA ID then US ID.
  `campaign-translation.ts:42` `campaign.audience.countries.map(country => locations.get(country))` → `[...locations.values()]`. **RED** (`expected [ '6252001', '6251999' ] to deeply equal [ '6251999', '6252001' ]`).
- **refuses subsecond schedule changes without rounding**. Given otherwise mapped finite schedule + a one-millisecond start shift -> not_implemented.
  `campaign-translation.ts:64` ` && time % 1000 === 0` → (deleted). **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `capabilities.ts`

Lines 98.33% (177/180) → 98.33% (177/180). Branches 81.95% (109/133) → 81.61% (111/136). [capabilities.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/capabilities.tdd-1201.test.ts)

- **keeps configured DISABLE and active secondary evidence unknown**. Given contradictory disabled/active vendor states -> incomplete unknown.
  `capabilities.ts:206` `if (item.operation_status === "DISABLE" && state === "active") return "unknown";` → `if (item.operation_status === "DISABLE" && state === "active") return "paused";`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **treats any unrecognized secondary status as unknown**. Given enabled campaign + unfamiliar secondary state -> incomplete unknown.
  `capabilities.ts:205` `const state = secondaryStates[item.secondary_status] ?? "unknown";` → `const state = Object.hasOwn(secondaryStates, item.secondary_status) ? secondaryStates[item.secondary_status] : "unknown";`. **RED** (`Error: Expect test to fail`).

#### `events-payload.ts`

Lines 100.00% (5/5) → 100.00% (5/5). Branches 100.00% (3/3) → 100.00% (3/3). [events-payload.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/events-payload.tdd-1201.test.ts)

- **accepts one web event and rejects seeded batch sizes**. Given generated event collections -> accepts exactly one event with original data.
  `events-payload.ts:10` `})).length(1) });` → `})).min(1) });`. **RED** (`expected { event_source: 'web', …(2) } to deeply equal false`).
- **requires at least one supported hashed identifier**. Given valid one-event payload + no supported identifiers -> payload rejected.
  `events-payload.ts:8` `value.email !== undefined || value.phone !== undefined || value.external_id !== undefined` → `true`. **RED** (`expected true to be false // Object.is equality`).

#### `events.ts`

Lines 99.06% (106/107) → 99.06% (106/107). Branches 91.46% (75/82) → 91.56% (76/83). [events.tdd-1201.test.ts](../content/agent-plugins/tiktok-ads/io.github.ainsep.openmarketing/tests/events.tdd-1201.test.ts)

- **keeps an ambiguous rate-limit response unknown**. Given a possibly transmitted conversion + rate-limited outcome -> unknown receipt.
  `events.ts:150` `["unavailable", "protocol_mismatch", "cancelled", "limit_exceeded"]` → `["unavailable", "protocol_mismatch", "cancelled"]`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: true, …(1) }`).
- **redacts provider details on an explicit pre-egress denial**. Given explicit forbidden response + private message -> same code with fixed denial text.
  `events.ts:151` `"TikTok dispatch denied before egress"` → `required.response.error.message`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

### Microsoft

#### `campaign-deployment.ts`

Lines 100.00% (169/169) → 100.00% (169/169). Branches 86.11% (124/144) → 87.24% (130/149). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **returns a parked readback refusal for valid saved references without I/O**. Given valid paused plan + saved campaign ID -> not_implemented because readback RPCs use POST.
  `campaign-deployment.ts:58` `return failure({ code: "not_implemented" });` → `return failure({ code: "unavailable" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **stops after admission is withdrawn during the dispatch checkpoint**. Given admitted deployment + checkpoint revokes admission -> unknown before credential lookup or vendor write.
  `campaign-deployment.ts:220` `if (!required.input.liveConfiguration.admitted) return failure({ code: "forbidden" });` → `if (!required.input.dependencies.configuration.admitted) return failure({ code: "forbidden" });`. **RED** (`expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }`).

#### `campaign-translation.ts`

Lines 98.50% (66/67) → 100.00% (67/67). Branches 96.07% (49/51) → 98.14% (53/54). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **uses local calendar days across the Pacific spring DST change**. Given two local days spanning spring DST -> March 7 through March 8 inclusive.
  `campaign-translation.ts:57` `intent.schedule.window.end - 1` → `intent.schedule.window.end`. **RED** (`expected { start: { Year: 2026, …(2) }, …(2) } to deeply equal { start: { Year: 2026, …(2) }, …(2) }`).
- **rejects a resolved bid in a different currency**. Given matching USD account and budget + EUR bid -> conflict.
  `campaign-translation.ts:65` ` || resolved.maxCpc.currency !== resolved.currency` → (deleted). **RED** (`expected { ok: true, value: { …(9) } } to deeply equal { ok: false, error: { …(3) } }`).
- **recovers from an unserializable input on a subsequent bound snapshot**. Given cyclic input then flat input -> sanitized failure then an independent snapshot.
  `campaign-translation.ts:72` `catch { return failure({ code: "invalid_input" }); }` → `catch { return failure({ code: "unavailable" }); }`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `capabilities.ts`

Lines 95.83% (92/96) → 95.83% (92/96). Branches 66.66% (34/51) → 70.37% (38/54). [capabilities.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/capabilities.tdd-1201.test.ts)

- **uses the credential's agency customer override for a scoped RPC**. Given retrieved customer 234 + credential agency owner 987 -> request scoped with customer 987.
  `capabilities.ts:89` `credential.value.customerId ?? required.customerId` → `required.customerId`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: true, …(1) }`).
- **rejects a canonical token at its exact expiry before egress**. Given current clock equals bound token expiry -> expired without using the token.
  `capabilities.ts:103` `parsed.data.expiresAt <= now` → `parsed.data.expiresAt < now`. **RED** (`Error: Expired credentials must not reach Microsoft`).

#### `capi.ts`

Lines 99.02% (102/103) → 99.02% (102/103). Branches 88.75% (71/80) → 88.88% (72/81). [capi.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/capi.tdd-1201.test.ts)

- **parks conversion delivery until the goal is two hours old**. Given a mapped goal one millisecond short of two hours -> not_implemented before credentials.
  `capi.ts:102` `now - goal.createdAt < 7200000` → `now - goal.createdAt < 7199999`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }`).
- **refuses to re-send a conversion during reconciliation**. Given known conversion request and no documented receipt endpoint -> unknown without effects.
  `capi.ts:64` `return prepared.ok ? unknown() : prepared;` → `return prepared.ok ? { ok: true, value: { status: "delivered" } } : prepared;`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).

#### `commands.ts`

Lines 100.00% (32/32) → 100.00% (32/32). Branches 68.42% (13/19) → 81.81% (18/22). [commands.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/commands.tdd-1201.test.ts)

- **pins the status request to the account and exact ordered campaign IDs**. Given two campaign IDs + account -> fixed CampaignManagement RPC and preserved IDs.
  `commands.ts:43` `path: "Campaigns/QueryByIds"` → `path: "Campaigns/QueryByAccountId"`. **RED** (`expected { …(3) } to deeply equal { …(3) }`).
- **returns the page-10000 index and stops after that page**. Given a filled account page at either side of cap -> preserves page contents and correct continuation.
  `commands.ts:31` `next <= 10000` → `next < 10000`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **projects campaign rows against the selected account and discards private fields**. Given a Search campaign result and account 123 -> normalized IDs and only public projected data.
  `commands.ts:36` `accountId: required.configuration.accountId` → `accountId: required.configuration.customerId`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **rejects duplicate accounts even when ID wire types differ**. Given account ID 123 represented as a number and text in one page -> atomic mismatch.
  `commands.ts:29` `new Set(items.map(item => item.Id)).size !== items.length` → `new Set(items.map(item => item.Name)).size !== items.length`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **accepts exact vendor IDs and rejects generated IDs just beyond the safe boundary**. Given seeded IDs on either side of MAX_SAFE_INTEGER -> only exactly representable IDs parse.
  `commands.ts:8` `Number.isSafeInteger(Number(value))` → `Number.isInteger(Number(value))`. **RED** (`expected true to be false // Object.is equality`).

#### `ports.ts`

Lines 100.00% (12/12) → 100.00% (12/12). Branches 100.00% (3/3) → 100.00% (3/3). [ports.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/ports.tdd-1201.test.ts)

- **defaults account discovery to the first full page**. Given a bare account discovery command -> page zero and size one hundred.
  `ports.ts:8` `max(100).default(100)` → `max(100).default(50)`. **RED** (`expected { kind: 'list_accounts', …(2) } to deeply equal { kind: 'list_accounts', …(2) }`).
- **bounds report windows to 366 complete UTC days**. Given 366 or 367 UTC days -> only 366 parses.
  `ports.ts:6` `<= 366 * dayMs` → `< 366 * dayMs`. **RED** (expected valid boundary input was rejected).
- **returns different static messages for different boundary failure codes**. Given unavailable then forbidden -> sanitized typed errors for each code.
  `ports.ts:65` `message: "Microsoft Ads request " + required.code` → `message: "Microsoft Ads request unavailable"`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `reporting.ts`

Lines 100.00% (286/286) → 100.00% (286/286). Branches 87.50% (217/248) → 87.69% (221/252). [reporting.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/reporting.tdd-1201.test.ts)

- **returns no_data when a successful report has no file URL**. Given a report ID followed by success with null download URL -> exact no_data receipt without archive access.
  `reporting.ts:155` `required.rows.length ? "reported" : "no_data"` → `"reported"`. **RED** (`expected { ok: true, value: { …(9) } } to deeply equal { ok: true, value: { …(9) } }`).
- **keeps non-Search campaigns unknown without inspecting child ads**. Given selected Shopping campaign -> incomplete unknown without attempting Search-only children.
  `reporting.ts:264` `if (required.campaign.CampaignType !== "Search") return { ok: true, value: null };` → `if (required.campaign.CampaignType === "Search") return { ok: true, value: null };`. **RED** (`Error: Unexpected status RPC`).

#### `transport.ts`

Lines 100.00% (202/202) → 100.00% (202/202). Branches 83.13% (138/166) → 84.21% (144/171). [transport.tdd-1201.test.ts](../content/agent-plugins/microsoft-ads/io.github.ainsep.openmarketing/tests/transport.tdd-1201.test.ts)

- **maps a private HTTP 429 response to a static limit failure**. Given exact Microsoft RPC + 429 with private diagnostics -> limit_exceeded without provider text.
  `transport.ts:132` `response.status === 429 ? "limit_exceeded" : "unavailable"` → `"unavailable"`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **preserves valid candidate data received as the RPC deadline expires**. Given 15-second deadline abort + parsed response from an already dispatched RPC -> expired with received evidence.
  `transport.ts:134` `return { ...failure({ code: "expired" }), receivedBody: result.value };` → `return failure({ code: "expired" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) }, …(1) }`).
- **concatenates stream chunks exactly at the declared byte ceiling**. Given a four-byte buffered response and ceiling four -> original four bytes.
  `transport.ts:163` `if (size > required.maxBytes)` → `if (size >= required.maxBytes)`. **RED** (`expected false to deeply equal [ 17, 42, +0, 255 ]`).

### Reddit

#### `campaign-deployment.ts`

Lines 100.00% (9/9) → 100.00% (9/9). Branches 100.00% (2/2) → 100.00% (2/2). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **rejects even an empty plan while deployment is parked**. Given no official deployment schema + empty plan -> schema refusal.
  `campaign-deployment.ts:7` `z.never()` → `z.strictObject({})`. **RED** (`expected true to be false // Object.is equality`).
- **refuses dispatch before checkpointing or provider effects**. Given paused-looking plan + parked deployment -> unavailable without external effects.
  `campaign-deployment.ts:23` `  return deploymentUnavailable();` → `  await _required.checkpoint({ step: "campaign", phase: "dispatch", references: {} }); return deploymentUnavailable();`. **RED** (`expected { checkpoints: [ { …(3) } ], …(2) } to deeply equal { checkpoints: [], …(2) }`).
- **refuses readback while preserving fixed references**. Given saved IDs + parked readback -> unavailable with references intact and no effects.
  `campaign-deployment.ts:32` `  return deploymentUnavailable();` → `  Reflect.deleteProperty(_required.references as object, "campaign"); return deploymentUnavailable();`. **RED** (`expected { Object (references, credentials, ...) } to deeply equal { references: { …(2) }, …(2) }`).

#### `campaign-translation.ts`

Lines 100.00% (6/6) → 100.00% (6/6). Branches 100.00% (2/2) → 100.00% (2/2). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **refuses translation without reading caller-asserted evidence**. Given getter-backed input + missing official evidence -> fixed refusal without reading input.
  `campaign-translation.ts:9` `return deploymentUnavailable();` → `return _required.resolved === undefined ? { ok: false, error: { code: "invalid_input", message: "Missing evidence", retryable: false } } : deploymentUnavailable();`. **RED** (`Error: resolved data was read`).
- **reports the same non-retryable evidence failure on successive calls**. Given missing authoritative schemas + repeated refusal -> fixed sanitized failure.
  `campaign-translation.ts:14` `retryable: false` → `retryable: true`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `commands.ts`

Lines 100.00% (47/47) → 100.00% (47/47). Branches 97.43% (38/39) → 97.56% (40/41). [commands.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/commands.tdd-1201.test.ts)

- **encodes an opaque token as a single business query parameter**. Given business discovery + cursor a+b&x=2 -> one encoded continuation parameter.
  `commands.ts:39` `url.searchParams.set("page.token", command.pageToken)` → `url.searchParams.set("page.token", encodeURIComponent(command.pageToken))`. **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: true, …(1) }`).
- **encodes a report POST under the bound account**. Given a report + a2_other binding -> account-scoped report endpoint.
  `commands.ts:33` `/ad_accounts/${required.accountId}/reports` → `/ad_accounts/a2_fixture/reports`. **RED** (`expected { …(2) } to deeply equal { …(2) }`).
- **refuses parked account and campaign listings**. Given a valid account or campaign listing -> non-retryable evidence refusal.
  `commands.ts:34` `code: "not_implemented", message: "NEEDS: official Reddit` → `code: "unavailable", message: "NEEDS: official Reddit`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **round-trips seeded continuation tokens in same-resource links**. Given same-origin links + seeded distinct cursor text -> exact decoded cursor.
  `commands.ts:59` `value: token.data` → `value: encodeURIComponent(token.data)`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).
- **rejects a continuation that changes the page size**. Given size seven + continuation asks for size eight -> protocol mismatch.
  `commands.ts:56` `next.searchParams.get("page.size") !== current.searchParams.get("page.size")` → `next.searchParams.get("page.size") === current.searchParams.get("page.size")`. **RED** (`expected { ok: true, value: 'next' } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects a continuation with a duplicate query key**. Given same-resource link + two page.token keys -> protocol mismatch.
  `commands.ts:55` `new Set(entries.map(([key]) => key)).size !== entries.length` → `false`. **RED** (`expected { ok: true, value: 'first' } to deeply equal { ok: false, error: { …(3) } }`).
- **treats a missing continuation as end of paging**. Given absent next link + prior token -> null continuation.
  `commands.ts:49` `if (required.next == null) return { ok: true, value: null };` → `if (required.next == null) return { ok: true, value: required.pageToken ?? null };`. **RED** (`expected { ok: true, value: 'last' } to deeply equal { ok: true, value: null }`).

#### `metrics-status.ts`

Lines 100.00% (64/64) → 100.00% (64/64). Branches 95.23% (40/42) → 95.45% (42/44). [metrics-status.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/metrics-status.tdd-1201.test.ts)

- **uses effective vendor status when configured state disagrees**. Given configured ACTIVE + each recognized effective state -> canonical effective status.
  `metrics-status.ts:21` `statuses[parsed.data.data.effective_status!]` → `statuses[parsed.data.data.configured_status!]`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **maps absent and unrecognized effective states to unknown**. Given configured ACTIVE + absent/null/unknown effective state -> unknown.
  `metrics-status.ts:21` `] : "unknown", disapprovalDescriptions` → `] : "active", disapprovalDescriptions`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`).
- **refuses a campaign ID owned by a different account**. Given expected campaign ID + foreign account ownership -> forbidden.
  `metrics-status.ts:20` `parsed.data.data.account_id !== required.accountId` → `false`. **RED** (`expected { ok: true, value: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **drops exclusive-end overfetch and retains exact in-range spend**. Given in-range row + exclusive end row -> only the in-range exact micros.
  `metrics-status.ts:52` `item.date < required.days.end` → `item.date <= required.days.end`. **RED** (`expected false to deeply equal [ { day: '2026-10-20', …(2) } ]`).
- **validates ownership on exclusive-end rows before discarding them**. Given valid row + foreign row on exclusive end -> forbidden for whole batch.
  `metrics-status.ts:75` `item.account_id !== required.connection.accountId` → `item.account_id !== required.connection.accountId && item.date !== required.days.end`. **RED** (`expected { ok: true, value: { …(16) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `ports.ts`

Lines — (0/0) → — (0/0). Branches 100.00% (1/1) → 100.00% (1/1). V8 reports a synthetic module branch for this type-only source. [ports.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/ports.tdd-1201.test.ts)

- **binds the credential port to the configured connection and account**. Given business listing on a selected account + typed broker -> broker authorizes the precise configured pair.
  `transport.ts:59` `const access = await dependencies.credentials.access({ connectionId: configuration.connectionId, accountId: configuration.accountId }, optional);` → `const access = await dependencies.credentials.access({ connectionId: configuration.connectionId, accountId: null }, optional);`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(4) } }`).
- **Static contract check**. `ports.ts:13` `access(required: { connectionId: string; accountId: string | null }` → `access(required: { connectionId: string; accountId: string }`. **RED** (TypeScript TS2344 at the `expectTypeOf` assertion).

#### `reporting.ts`

Lines 100.00% (38/38) → 100.00% (38/38). Branches 94.11% (32/34) → 100.00% (36/36). [reporting.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/reporting.tdd-1201.test.ts)

- **keeps aggregate bounds in UTC without millisecond suffixes**. Given one UTC day + account aggregate -> exact start, end and account breakdown.
  `reporting.ts:36` `new Date(command.window.end).toISOString().replace(".000Z", "Z")` → `new Date(command.window.end - dayMs).toISOString().replace(".000Z", "Z")`. **RED** (`expected { data: { …(5) } } to deeply equal { data: { …(5) } }`).
- **uses the campaign and date breakdowns for daily campaign reports**. Given a campaign-grain day range -> CAMPAIGN_ID and DATE breakdowns.
  `reporting.ts:43` `"CAMPAIGN_ID", "DATE"` → `"CAMPAIGN_ID", "AD_ACCOUNT_ID"`. **RED** (`expected { Object (data) } to deeply equal { Object (data) }`).
- **enforces the inclusive 31-day ceiling for seeded UTC windows**. Given seeded UTC windows -> accept through 31 days and reject larger windows.
  `reporting.ts:13` `<= 31 * dayMs` → `< 31 * dayMs`. **RED** (`expected false to deeply equal { start: 1814486400000, …(1) }`).
- **rejects a campaign report row without a campaign ID**. Given campaign pivot + account-only metric row -> atomic protocol mismatch.
  `reporting.ts:58` `metrics.some(row => row.campaign_id === undefined)` → `metrics.some(row => row.campaign_id !== undefined)`. **RED** (`expected { ok: true, value: { …(10) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects a mismatched provider currency**. Given USD binding + well-formed EUR metric row -> atomic protocol mismatch.
  `reporting.ts:57` `row.currency !== required.currency` → `row.currency === required.currency`. **RED** (`expected { ok: true, value: { …(10) } } to deeply equal { ok: false, error: { …(3) } }`).
- **preserves the maximum-safe spend string alongside null impressions**. Given bound account + maximum safe spend, null impressions and zero clicks -> exact values.
  `reporting.ts:59` `String(row.spend)` → `String(Math.round(row.spend / 10) * 10)`. **RED** (`expected [ { entityId: 'a2_fixture', …(3) } ] to deeply equal [ { entityId: 'a2_fixture', …(3) } ]`).

#### `transport.ts`

Lines 99.59% (243/244) → 99.59% (243/244). Branches 85.00% (153/180) → 85.08% (154/181). [transport.tdd-1201.test.ts](../content/agent-plugins/reddit-ads/io.github.ainsep.openmarketing/tests/transport.tdd-1201.test.ts)

- **maps a Reddit 429 to a sanitized non-retryable limit failure**. Given business GET + provider 429 with private body -> sanitized limit_exceeded.
  `transport.ts:143` `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **permits a second explicit read after provider failure**. Given transient provider failure + explicit retry -> new decoded receipt.
  `transport.ts:69` `return decodePage({ prepared: prepared.value, input: response.value, retrievedAt: dependencies.clock.now({}) });` → `return decodePage({ prepared: prepared.value, input: response.value, retrievedAt: -1 });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(4) } }`).
- **passes the injected 15-second deadline into the business request**. Given host deadline abort during request -> unavailable within injected timeout budget.
  `transport.ts:78` `const deadline = required.dependencies.createDeadline({ timeoutMs: 15000 });` → `const deadline = required.dependencies.createDeadline({ timeoutMs: 30000 });`. **RED** (`expected [ 30000 ] to deeply equal [ 15000 ]`).

### Snapchat

#### `campaign-deployment.ts`

Lines 100.00% (134/134) → 100.00% (134/134). Branches 84.44% (76/90) → 86.02% (80/93). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **refuses launch if a bound creative no longer proves ownership**. Given valid paused plan + scoped creative response with foreign ownership -> unknown before checkpoint or write.
  `campaign-deployment.ts:142` `creative.id === input.plan.ad.creative_id && creative.ad_account_id === input.configuration.accountId` → `creative.id === input.plan.ad.creative_id`. **RED** (`expected [ { step: 'campaign', …(2) } ] to deeply equal []`).
- **returns remaining saved IDs without lookup when the campaign ID is missing**. Given saved squad without campaign -> unknown, no reconciliation requests.
  `campaign-deployment.ts:51` `if (!references.campaign) return receipt({ references });` → `if (!references.campaign) return receipt({ references: {} });`. **RED** (`expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }`).

#### `campaign-translation.ts`

Lines 100.00% (76/76) → 100.00% (76/76). Branches 91.66% (33/36) → 91.89% (34/37). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **scales seeded USD cent amounts to equal campaign and squad micros**. Given seeded valid USD cent budgets -> exact integer micros at both hierarchy levels.
  `campaign-translation.ts:93` `BigInt(6 - required.exponent)` → `BigInt(5 - required.exponent)`. **RED** (`expected false to deeply equal [ 315230000, 315230000 ]`).
- **rejects foreign creative ownership before constructing a paused plan**. Given matching creative ID and digest + creative from a foreign account -> conflict.
  `campaign-translation.ts:84` ` && resolved.creativeAccountId === resolved.accountId` → (deleted). **RED** (`expected { ok: true, value: { …(6) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects duration drift across the campaign and ad squad**. Given a translated paused plan + different squad end time -> invalid plan.
  `campaign-translation.ts:49` `campaign.end_time === squad.end_time && ` → (deleted). **RED** (`expected true to be false // Object.is equality`).

#### `capi.ts`

Lines 100.00% (78/78) → 100.00% (78/78). Branches 90.00% (54/60) → 90.16% (55/61). [capi.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/capi.tdd-1201.test.ts)

- **refuses an offline event if the Pixel belongs to another account**. Given otherwise owned conversion + Pixel owned by foreign account -> forbidden without credential effects.
  `capi.ts:57` ` || configuration.pixelAccountId !== configuration.accountId` → (deleted). **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **returns unknown during reconciliation without obtaining a Pixel token**. Given valid historical event and no verified receipt lookup -> unknown without credential access.
  `capi.ts:35` `return prepared.ok ? unknown() : prepared;` → `return prepared.ok ? { ok: true, value: { status: "delivered" } } : prepared;`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).

#### `commands.ts`

Lines 100.00% (83/83) → 100.00% (83/83). Branches 92.53% (62/67) → 94.28% (66/70). [commands.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/commands.tdd-1201.test.ts)

- **encodes an account-scoped campaign list with an opaque cursor**. Given bound account and opaque cursor + unusual characters -> a single encoded query value.
  `commands.ts:26` `url.searchParams.set("cursor", command.cursor)` → `url.searchParams.set("cursor", encodeURIComponent(command.cursor))`. **RED** (`expected { method: 'GET', …(1) } to deeply equal { …(2) }`).
- **requests swipe metrics for a campaign TOTAL report**. Given selected campaign + TOTAL window -> fixed campaign stats fields including swipe count.
  `commands.ts:21` `"spend,impressions,swipes"` → `"spend,impressions"`. **RED** (`expected { …(2) } to deeply equal { …(2) }`).
- **rejects an ambiguous provider continuation with two cursor values**. Given valid campaign and same-path continuation with duplicate cursors -> protocol mismatch.
  `commands.ts:93` ` || next.searchParams.getAll("cursor").length !== 1` → (deleted). **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects a campaign readback carrying a different requested campaign ID**. Given selected account with a different campaign ID in ownership GET -> forbidden.
  `commands.ts:75` ` || items[0].id !== required.ownershipId` → (deleted). **RED** (`expected { ok: true, value: { …(2) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `ports.ts`

Lines 100.00% (26/26) → 100.00% (26/26). Branches 100.00% (2/2) → 100.00% (2/2). [ports.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/ports.tdd-1201.test.ts)

- **defaults the campaign list to 100 and refuses requests below 50**. Given valid report list bindings and omitted size or 49 -> default 100 or refusal.
  `ports.ts:8` `z.number().int().min(50).max(100).default(100)` → `z.number().int().min(49).max(100).default(100)`. **RED** (`expected true to be false // Object.is equality`).
- **round-trips legal seeded cursors while rejecting inserted whitespace**. Given base64-like seeded cursor text with or without whitespace -> exact round-trip or refusal.
  `ports.ts:7` `+\/=-` → `+\/ =-`. **RED** (`expected true to be false // Object.is equality`).
- **keeps discovery bindings account-null and currency codes uppercase**. Given discovery account null + USD or usd -> preserves bound configuration or rejects lowercase.
  `ports.ts:25` `/^[A-Z]{3}$/` → `/^[A-Za-z]{3}$/`. **RED** (`expected true to be false // Object.is equality`).

#### `reporting.ts`

Lines 100.00% (28/28) → 100.00% (28/28). Branches 96.29% (26/27) → 100.00% (28/28). [reporting.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/reporting.tdd-1201.test.ts)

- **accepts local midnight across DST and rejects a fractional offset**. Given spring DST transition + account-local boundaries with or without fractional seconds -> valid only at exact midnight.
  `reporting.ts:18` ` && new Date(value).getUTCMilliseconds() === 0` → (deleted). **RED** (`expected true to be false // Object.is equality`).
- **accepts equivalent offsets without losing exact campaign micros**. Given matching timestamps rendered in UTC + exact large micros -> same requested instants and lossless counters.
  `reporting.ts:41` `Date.parse(row.end_time) === Date.parse(window.end)` → `row.end_time === window.end`. **RED** (`expected false to deeply equal { reportWindow: { …(2) }, …(1) }`).
- **rejects an aggregate for a foreign campaign before exposing metrics**. Given bound account and requested campaign + different campaign stats ID -> forbidden.
  `reporting.ts:32` `row.id !== expectedId || ` → (deleted). **RED** (`expected { ok: true, value: { …(10) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `transport.ts`

Lines 98.91% (273/276) → 98.91% (273/276). Branches 78.10% (157/201) → 78.32% (159/203). [transport.tdd-1201.test.ts](../content/agent-plugins/snapchat-ads/io.github.ainsep.openmarketing/tests/transport.tdd-1201.test.ts)

- **refuses exact-expiry credentials before Snapchat egress**. Given token and clock exactly at expiry -> expired.
  `transport.ts:104` `now >= required.credential.expiresAt` → `now > required.credential.expiresAt`. **RED** (`expected { ok: true, value: undefined } to deeply equal { ok: false, error: { …(3) } }`).
- **preserves exact integer lexemes from the canonical metrics transport**. Given exact metrics mode + provider integer beyond safe JS range -> original decimal text.
  `transport.ts:143` `if (required.exactMetrics) return parseExactIntegerJson` → `if (!required.exactMetrics) return parseExactIntegerJson`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).
- **maps canonical HTTP rate limits even when the provider body is plain text**. Given valid bound read + non-JSON HTTP 429 -> sanitized rate-limit outcome.
  `transport.ts:181` `const body = await readBody({ response, exactMetrics: required.exactMetrics });` → `const body = response.status === 429 ? { ok: true as const, value: null } : await readBody({ response, exactMetrics: required.exactMetrics });`. **RED** (`Error: Expect test to fail`).

### Pinterest

#### `campaign-deployment.ts`

Lines 100.00% (99/99) → 100.00% (99/99). Branches 87.69% (57/65) → 89.04% (65/73). [campaign-deployment.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/campaign-deployment.tdd-1201.test.ts)

- **denies a mismatched installed currency before journaling or egress**. Given valid reviewed GBP plan + install now bound to EUR -> conflict before effects.
  `campaign-deployment.ts:107` ` || plan.currency !== configuration.currency` → (deleted). **RED** (`expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }`).
- **retains a candidate ID if acknowledgement checkpointing throws**. Given valid provider campaign ID + durable acknowledgement cannot be written -> retained candidate ID, with no verification or descendants.
  `campaign-deployment.ts:124` `catch { return false; }` → `catch { return true; }`. **RED** (`expected [ [ 'POST', …(1) ], [ 'GET', …(1) ] ] to deeply equal [ [ 'POST', …(1) ] ]`).
- **preserves a saved orphan ad without scanning or recreating parents**. Given saved ad ID and no campaign ID -> unknown while preserving the ad ID.
  `campaign-deployment.ts:89` `if (!id) return failure({ code: "protocol_mismatch" });` → `if (!id) return { ok: true, value: {} };`. **RED** (`expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }`).

#### `campaign-translation.ts`

Lines 100.00% (57/57) → 100.00% (57/57). Branches 96.15% (25/26) → 96.29% (26/27). [campaign-translation.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/campaign-translation.tdd-1201.test.ts)

- **converts mapped budgets and bids with the selected three-digit currency exponent**. Given verified KWD metadata and integer minor units -> exact scaled cap and bid while preserving paused plan.
  `campaign-translation.ts:68` `10n ** BigInt(6 - resolved.currencyExponent)` → `10n ** BigInt(6 - 2)`. **RED** (`expected { ok: true, value: { …(6) } } to deeply equal { ok: true, value: { …(6) } }`).
- **rejects a resolved Pin bid in the wrong currency**. Given GBP account and cap + USD bid -> binding conflict.
  `campaign-translation.ts:59` ` && resolved.unitCost.currency === resolved.currency` → (deleted). **RED** (`expected { ok: true, value: { …(6) } } to deeply equal { ok: false, error: { …(3) } }`).
- **refuses a schedule with an inexact Unix-seconds end**. Given exact millisecond start + end shifted one millisecond -> unsupported before request construction.
  `campaign-translation.ts:66` ` || times.end % 1000 !== 0` → (deleted). **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `capi.ts`

Lines 100.00% (84/84) → 100.00% (84/84). Branches 95.83% (69/72) → 95.94% (71/74). [capi.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/capi.tdd-1201.test.ts)

- **rejects an event with subsecond occurrence rather than rounding it**. Given valid event binder + occurrence timestamp shifted one millisecond -> unsupported before credential lookup.
  `capi.ts:90` `if (request.event.occurredAt % 1000 !== 0)` → `if (!Number.isSafeInteger(request.event.occurredAt))`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **cannot acknowledge a processed receipt sent under an unexpected HTTP status**. Given approved single event + HTTP 201 with processed payload -> unknown outcome.
  `capi.ts:121` `response.value.status === 200 && ack.success` → `response.value.status >= 200 && response.value.status < 300 && ack.success`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`).

#### `commands.ts`

Lines 100.00% (29/29) → 100.00% (29/29). Branches 80.00% (12/15) → 88.23% (15/17). [commands.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/commands.tdd-1201.test.ts)

- **round-trips seeded bookmarks on account discovery without an account binding**. Given null account + list_accounts and seeded opaque bookmark -> fixed discovery URL preserving token.
  `commands.ts:26` `query.set("bookmark", command.pageToken)` → `query.set("bookmark", encodeURIComponent(command.pageToken))`. **RED** (`expected { method: 'GET', …(1) } to deeply equal { method: 'GET', …(1) }`).
- **refuses a campaign list without an installed account**. Given connection-only discovery binding + campaign listing -> forbidden without a wire request.
  `commands.ts:23` `if (command.kind !== "list_accounts" && configuration.accountId === null)` → `if (command.kind === "report" && configuration.accountId === null)`. **RED** (`expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }`).
- **keeps a date-valid aggregate report parked**. Given bound account and currency + valid legacy dates -> unavailable without a vendor URL.
  `commands.ts:34` `if (!query.ok) return query;` → `if (!query.ok) return failure({ code: "not_implemented" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **refuses report encoding if the account currency is unknown**. Given account without currency + malformed legacy date ordering -> unavailable prior to using an unknown currency.
  `commands.ts:32` `if (required.configuration.currency === null) return failure({ code: "unavailable" });` → `if (required.configuration.currency === null) return failure({ code: "invalid_input" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

#### `ports.ts`

Lines 100.00% (13/13) → 100.00% (13/13). Branches 100.00% (5/5) → 100.00% (5/5). [ports.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/ports.tdd-1201.test.ts)

- **accepts distinct campaign IDs and refuses duplicates at the 100-ID boundary**. Given campaign report + seeded distinct IDs or one repeated ID -> exact list or refusal.
  `ports.ts:4` `new Set(value).size === value.length` → `new Set(value).size <= value.length`. **RED** (`expected true to be false // Object.is equality`).
- **accepts the maximum bookmark length and refuses the next character**. Given bookmarks of 2048 and 2049 characters -> exact first token and rejection of oversized second token.
  `ports.ts:8` `.max(2048).regex` → `.max(2049).regex`. **RED** (`expected true to be false // Object.is equality`).

#### `transport.ts`

Lines 98.87% (263/266) → 98.87% (263/266). Branches 80.93% (174/215) → 81.22% (173/213). [transport.tdd-1201.test.ts](../content/agent-plugins/pinterest-ads/io.github.ainsep.openmarketing/tests/transport.tdd-1201.test.ts)

- **cancels the HTTP 429 body before a second explicit fresh read**. Given status-required GET + private HTTP 429 then a successful manual retry -> sanitized rate limit then fresh page.
  `transport.ts:156` `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **releases a stalled body when the host deadline aborts during consumption**. Given an in-progress streamed read + host deadline abort -> body cancelled and lock released with an unavailable outcome.
  `transport.ts:177` `if (required.signal.aborted) return failure({ code: "unavailable" });` → `if (required.signal.aborted) return failure({ code: "protocol_mismatch" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **rejects unsafe credential text before returning a bearer token**. Given scoped broker result + line break in token -> static protocol mismatch.
  `transport.ts:114` `return parsed.success ? { ok: true, value: parsed.data } : failure({ code: "protocol_mismatch" });` → `return parsed.success ? { ok: true, value: parsed.data } : failure({ code: "unauthenticated" });`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).
- **blocks a request when the immediate authority fence has been withdrawn**. Given valid token and fixed endpoint + live check false -> forbidden before fetch.
  `transport.ts:149` `if (required.isCurrent?.() === false)` → `if (required.isCurrent?.() === true)`. **RED** (`expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`).

## Contracts

A strict TypeScript check compiled all new test files. The two type-only target files have compile-time ABI checks and behavioral checks at their consuming boundaries. The delivery and status tests use plugin functions, synthetic credentials and scoped test transports.

## Expected failures

- TikTok `capabilities.ts` resolves an unrecognized secondary status through an inherited object key. The standard assertion receives `unavailable` where the canonical response should be `unknown` with incomplete coverage.
- Snapchat `transport.ts` tries to decode the canonical HTTP 429 body as JSON before using its HTTP status. The standard assertion receives `protocol_mismatch` for a plain-text 429 where it should receive `limit_exceeded`.

## Coverage limits and remaining work

- TypeScript erases LinkedIn `wire.ts` and Reddit `ports.ts`. Their static contract checks and consuming runtime tests provide the evidence where V8 has zero statements.
- Pinterest's legacy report encoder cannot reach the wire-success branch. `reportQuery` returns a refusal for both supported date shapes and invalid windows. The tests exercise the refusal through the encoder.
- Parked LinkedIn destination verification, Reddit deployment and Microsoft saved-deployment reconciliation have denial contracts today. Successful vendor behavior requires documented and implemented interfaces.
- The matrix records the new cases exercised within the time box. The branch denominators above show remaining paths. Vendor behavior and server-owned approval, spend and consent require host integration and vendor evidence beyond these synthetic suites.
- The separate read-only AI-Dev-Shop checkout was unavailable. The supplied TDD rules and the repository's `development/COMMON.md` guided the work.

## Migrations

This test change requires zero migrations.

## Workspace gate

The workspace-wide `corepack pnpm om:check` run stopped at lint with stale generated app output and lint findings outside the task set. Scoped ESLint and strict TypeScript passed for the new tests. `om:boundaries` passed. The separate workspace gate-test run recorded four timeouts while the plugin suite checks passed with the baseline manifest failures listed above.
