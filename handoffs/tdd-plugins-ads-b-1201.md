# Ads plugin TDD report

Base `81dff709` from `origin/om/overnight-1130`. Work branch `om/tdd-plugins-ads-b-1201`.

Added 98 behavior tests across the 35 source modules with no direct import from the baseline test tree. Each of the eight plugins has a new `adapter.tdd-1201.test.ts`. The VK manifest test also now checks the existing exact `displayName` value. The frozen install and the 21-package build succeeded. The lockfile, plugin sources, manifests, and declared fingerprints match the base revision.

## Verification

| Plugin | Baseline whole suite | Final whole suite with coverage | New tests |
| --- | ---: | ---: | ---: |
| `amazon-ads` | 119 passed | 127 passed | 8 |
| `apple-search-ads` | 60 passed | 72 passed | 12 |
| `x-ads` | 151 passed | 166 passed | 15 |
| `yandex-direct` | 148 passed | 163 passed | 15 |
| `vk-ads` | 73 passed, 1 failed | 82 passed | 8 |
| `naver-ads` | 131 passed | 143 passed | 12 |
| `kakao-ads` | 61 passed | 75 passed | 14 |
| `line-ads` | 107 passed | 121 passed | 14 |

All eight suites ran with `npx vitest run io.github.ainsep.openmarketing/tests` from their respective plugin directories. Both V8 coverage runs included the full `io.github.ainsep.openmarketing/src` tree in each plugin. The pristine VK baseline was rerun with `--coverage.reportOnFailure` so the stale manifest assertion did not prevent recording coverage.

The eight plugin TypeScript checks and the changed-file ESLint check passed. `corepack pnpm om:check` stopped in repository-wide lint. It reported 42 code findings in untouched app, chart plugin, and CI script files, plus 169 stale or invalid generated app outputs and two generated `features/jobs` checksum mismatches. The standalone boundary check, 93 development gate tests, and metrics integrity check passed.

## Coverage for the 35 target modules

Lines 99.25% (3457/3483) → 99.34% (3460/3483). Branches 89.42% (2469/2761) → 90.10% (2548/2828). The baseline already exercised these modules transitively through public entries and test fixtures. The table uses the branch totals V8 emitted in each run.

| Plugin and source file | Lines before → after | Branches before → after |
| --- | --- | --- |
| `amazon-ads/ports.ts` | 100.00% (3/3) → 100.00% (3/3) | 100.00% (3/3) → 100.00% (3/3) |
| `amazon-ads/transport.ts` | 98.97% (194/196) → 98.97% (194/196) | 83.87% (130/155) → 84.37% (135/160) |
| `apple-search-ads/campaign-deployment.ts` | 98.64% (146/148) → 98.64% (146/148) | 92.79% (103/111) → 92.85% (104/112) |
| `apple-search-ads/campaign-translation.ts` | 100.00% (72/72) → 100.00% (72/72) | 86.48% (32/37) → 94.87% (37/39) |
| `apple-search-ads/commands.ts` | 100.00% (27/27) → 100.00% (27/27) | 91.66% (11/12) → 92.30% (12/13) |
| `apple-search-ads/transport.ts` | 97.29% (144/148) → 99.32% (147/148) | 88.13% (104/118) → 88.42% (107/121) |
| `x-ads/campaign-deployment.ts` | 99.27% (136/137) → 99.27% (136/137) | 86.27% (88/102) → 86.66% (91/105) |
| `x-ads/campaign-translation.ts` | 100.00% (47/47) → 100.00% (47/47) | 84.21% (16/19) → 85.71% (18/21) |
| `x-ads/capi.ts` | 98.63% (72/73) → 98.63% (72/73) | 80.35% (45/56) → 82.75% (48/58) |
| `x-ads/commands.ts` | 100.00% (38/38) → 100.00% (38/38) | 100.00% (24/24) → 100.00% (24/24) |
| `x-ads/reporting.ts` | 100.00% (119/119) → 100.00% (119/119) | 90.17% (101/112) → 92.37% (109/118) |
| `x-ads/transport.ts` | 99.77% (439/440) → 99.77% (439/440) | 91.18% (362/397) → 91.50% (366/400) |
| `yandex-direct/campaign-deployment.ts` | 99.36% (156/157) → 99.36% (156/157) | 86.77% (105/121) → 88.18% (112/127) |
| `yandex-direct/campaign-translation.ts` | 100.00% (58/58) → 100.00% (58/58) | 94.11% (32/34) → 94.73% (36/38) |
| `yandex-direct/commands.ts` | 100.00% (58/58) → 100.00% (58/58) | 96.77% (60/62) → 96.77% (60/62) |
| `yandex-direct/reporting.ts` | 100.00% (55/55) → 100.00% (55/55) | 93.18% (41/44) → 93.33% (42/45) |
| `yandex-direct/transport.ts` | 100.00% (160/160) → 100.00% (160/160) | 90.64% (126/139) → 90.78% (128/141) |
| `vk-ads/campaign-deployment.ts` | 100.00% (12/12) → 100.00% (12/12) | 100.00% (6/6) → 100.00% (6/6) |
| `vk-ads/campaign-translation.ts` | 100.00% (3/3) → 100.00% (3/3) | 100.00% (1/1) → 100.00% (1/1) |
| `vk-ads/ports.ts` | N/A (0 executable) → N/A (0 executable) | 100.00% (1/1) → 100.00% (1/1) |
| `vk-ads/transport.ts` | 99.33% (150/151) → 99.33% (150/151) | 92.30% (108/117) → 93.49% (115/123) |
| `naver-ads/campaign-deployment.ts` | 100.00% (124/124) → 100.00% (124/124) | 90.81% (89/98) → 90.90% (90/99) |
| `naver-ads/campaign-translation.ts` | 100.00% (25/25) → 100.00% (25/25) | 100.00% (4/4) → 100.00% (4/4) |
| `naver-ads/commands.ts` | 100.00% (24/24) → 100.00% (24/24) | 90.00% (9/10) → 90.00% (9/10) |
| `naver-ads/reporting.ts` | 100.00% (126/126) → 100.00% (126/126) | 89.90% (98/109) → 91.07% (102/112) |
| `naver-ads/transport.ts` | 98.19% (327/333) → 98.19% (327/333) | 86.83% (244/281) → 86.92% (246/283) |
| `kakao-ads/commands.ts` | 100.00% (20/20) → 100.00% (20/20) | 88.88% (8/9) → 88.88% (8/9) |
| `kakao-ads/ports.ts` | N/A (0 executable) → N/A (0 executable) | 100.00% (1/1) → 100.00% (1/1) |
| `kakao-ads/reporting.ts` | 100.00% (37/37) → 100.00% (37/37) | 100.00% (32/32) → 100.00% (33/33) |
| `kakao-ads/transport.ts` | 100.00% (132/132) → 100.00% (132/132) | 93.38% (113/121) → 93.49% (115/123) |
| `line-ads/campaign-deployment.ts` | 99.12% (113/114) → 99.12% (113/114) | 97.64% (83/85) → 97.64% (83/85) |
| `line-ads/campaign-translation.ts` | 100.00% (45/45) → 100.00% (45/45) | 94.11% (32/34) → 94.59% (35/37) |
| `line-ads/ports.ts` | N/A (0 executable) → N/A (0 executable) | 100.00% (1/1) → 100.00% (1/1) |
| `line-ads/reporting.ts` | 100.00% (127/127) → 100.00% (127/127) | 84.46% (87/103) → 86.91% (93/107) |
| `line-ads/transport.ts` | 97.81% (268/274) → 97.81% (268/274) | 83.66% (169/202) → 83.98% (173/206) |

## Reproduced product bugs

- Kakao `transport.ts` accepts a malformed UTF-8 byte inside an otherwise valid JSON campaign name and returns `�` in a successful body. The expected assertion requires a whole-response `protocol_mismatch`.
- LINE `transport.ts` also accepts malformed UTF-8 in a JSON campaign name and returns a successful page with `�`. The expected assertion requires `protocol_mismatch`.
- LINE `reporting.ts` treats the inherited `Object.prototype.toString` property as a known campaign rejection reason. It returns `disapproved` and `toString: function toString() { [native code] }` instead of an unknown observation with no descriptions.

Each bug reproduced as a failed assertion with `it` on the baseline source. The committed tests use `it.fails` and carry one-line bug comments. Each temporary one-line correction made its corresponding `it.fails` result go red because the assertion unexpectedly passed. All corrections were reverted.

## Outcome matrix and mutation evidence

Every row below has one selected Vitest test that went red with the listed one-line change. Each mutation run exited 1 with exactly that test failing. The changed source was restored byte for byte before running the full suites. For the runtime contracts in type-only `ports.ts` files, mutation evidence points to the consuming transport.

### amazon-ads

#### `ports.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a boundary error code, produce the exact Amazon error with no provider payload and no retry permission. | returns a redacted non-retryable Amazon error | `retryable: false` → `retryable: true`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L13) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a throttled discovery request and a subsequent explicit retry, expose limit_exceeded and then decode the profile with the retry operation ID. | maps an Amazon 429 to limit exceeded before an explicit retry | `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L19) |
| Given an EU credential and ad-group list body, send the exact scoped POST to the EU /list route, retaining the response status and body. | uses the EU deployment path and Sponsored Products ad-group media | `(required.read ? "/list" : "")` → `(required.read ? "" : "/list")`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L35) |
| Given an envelope whose expiry is the injected time and a later valid credential, refuse the first before egress and decode discovery on the subsequent invocation. | rejects a broker token exactly at expiry | `if (now >= required.credential.expiresAt)` → `if (now > required.credential.expiresAt)`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L59) |
| Given a pending profile request whose injected deadline aborts, return a redacted unavailable error and permit a fresh caller invocation. | treats an expired Amazon network deadline as unavailable | `dependencies.createDeadlineSignal({ timeoutMs: 15000 })` → `dependencies.createDeadlineSignal({ timeoutMs: 16000 })`. **RED** AssertionError: expected { observedAbort: true, budget: 16000 } to deeply equal { observedAbort: true, budget: 15000 }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L80) |
| Given a scoped report with independently configured profile/report currencies, reject the mismatch. Once binding agrees, use the report account header and return sanitized status. | refuses Amazon reports when profile currency disagrees with report currency | `&& reporting.profileCurrency === reporting.reportCurrency` → *removed*. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L99) |
| Given a report POST whose response is HTTP 207, preserve operation identity with unknown status and no hint to retry. | turns an ambiguous Amazon report-create response into an unknown receipt | `required.status >= 500 \|\| required.status === 207` → `required.status >= 500 \|\| required.status === 208`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L118) |
| Given exact portable configuration and live-effect ports that reject invocation, return an empty capabilities registry repeatedly without touching those ports. | leaves Amazon canonical reads parked on repeated factory calls | `export const createCapabilities: PluginCapabilitiesFactory = () => ({});` → `export const createCapabilities: PluginCapabilitiesFactory = () => ({ "campaign.status.v1": async () => failure({ code: "unavailable" }) });`. **RED** AssertionError: expected { …(1) } to deeply equal {}. [test](../content/agent-plugins/amazon-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L138) |

### apple-search-ads

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given one saved campaign ID, get only that exact campaign and retain a verified partial hierarchy with unknown status. | returns a partial Apple receipt without discovering any missing child | `status: required.status ?? "unknown"` → `status: required.status ?? "acknowledged"`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L79) |
| Given saved hierarchy references changed by the caller during a pending read, reconcile using the original three exact GET URLs and IDs. | keeps Apple recovery IDs stable while the first read is pending | `step, references: refs.data }, optional);` → `step, references: required.references as References }, optional);`. **RED** AssertionError: expected { status: 'unknown', …(2) } to deeply equal { status: 'acknowledged', …(2) }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L94) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given resolved JPY/USD/BHD bindings and seeded positive minor units, translate exact wire money without numeric rounding. | round trips exact Apple minor units for zero two and three decimal currencies | `required.exponent === 0 ? digits` → `required.exponent === 0 ? digits + ".0"`. **RED** AssertionError: expected { units: 10n, currency: 'JPY', …(1) } to deeply equal { units: 1n, currency: 'JPY', …(1) }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L40) |
| Given equal decimals with different scale and invalid wire amounts, normalize equal amounts exactly and reject malformed input. | compares Apple decimals independently of trailing zeros | `fraction.padEnd(64, "0")` → `fraction.padStart(64, "0")`. **RED** AssertionError: expected [ …(3) ] to deeply equal [ …(3) ]. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L61) |
| Given an oversized multibyte candidate, a cycle, and a subsequent normal object, return typed failures then independent serialized data. | snapshots Apple input using serialized UTF-8 byte length | `Buffer.byteLength(json) > 65536` → `json.length > 65536`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L67) |

#### `commands.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given seeded valid offsets and limits, send an exact POST query sorted by ID, requesting total count. | encodes Apple campaign pagination and total counting | `fetchTotalCount: true` → `fetchTotalCount: false`. **RED** AssertionError: expected { …(3) } to deeply equal { …(3) }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L14) |
| Given account discovery, send a bodyless GET to the v1 ACL route. | keeps Apple account discovery on the ACL endpoint | `url: base + "/acls"` → `url: base + "/accounts"`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L28) |
| Given matching paging metadata and a row beyond totalCount, reject it atomically. The next consistent page retains pagination provenance. | rejects Apple pages that extend past their declared total | `offset + returned > pagination.totalCount` → `offset + returned > pagination.totalCount + 1`. **RED** AssertionError: expected { Object (ok, value) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L32) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a fixed campaign query returning 429 then valid campaign data, surface limit_exceeded and normalize exact money/account/IDs on retry. | redacts Apple throttling and decodes an explicit follow-up query | `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L118) |
| Given a pending fetch aborted by a 15-second deadline, propagate its abort and return an unavailable outcome. | classifies the Apple network deadline as unavailable | `AbortSignal.timeout(15000)` → `AbortSignal.timeout(14000)`. **RED** AssertionError: expected { budget: 14000, aborted: true } to deeply equal { budget: 15000, aborted: true }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L137) |
| Given discovery custody for a null account, preserve its signal and connection ID, redact an initial broker denial and return the next token. | carries account-free Apple binding and redacts custody denials | `accountId: required.configuration.accountId }, optional)` → `accountId: "123" }, optional)`. **RED** AssertionError: expected { input: { …(2) }, …(1) } to deeply equal { input: { …(2) }, …(1) }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L161) |
| Given a mixed scoped and foreign Apple campaign page, refuse all rows with protocol_mismatch even though the status and pagination are valid. | rejects an Apple campaign page with a foreign account row | `item.adAccountId !== required.configuration.accountId` → `item.adAccountId === "0"`. **RED** AssertionError: expected { ok: true, value: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/apple-search-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L176) |

### x-ads

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given saved references and vendor targeting with operator NEQ, keep all candidates and only the verified campaign/line item in the unknown receipt. | keeps X targeting with a contrary operator out of the recovered hierarchy | `required.row.operator_type !== "EQ"` → `required.row.operator_type === "EQ"`. **RED** AssertionError: expected { status: 'acknowledged', …(3) } to deeply equal { status: 'unknown', …(3) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L87) |
| Given an approved X plan and the host declining its exact campaign dispatch, return unknown without inventing candidate IDs or vendor request effects. | leaves X launch unknown when the owning journal refuses the first dispatch | `if (!await checkpoint({ ...required, phase: "dispatch" })) return false;` → `if (!await checkpoint({ ...required, phase: "dispatch" })) return true;`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L202) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given JPY values spanning a seeded integer range and the exact budget cap, translate in units of one million without rounding and refuse overflow. | preserves exact X JPY micros and rejects the next unsafe minor unit | `6 - required.exponent` → `5 - required.exponent`. **RED** AssertionError: expected { Object (currency, daily, ...) } to deeply equal { currency: 'JPY', …(2) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L70) |

#### `capi.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a validated synthetic event and grant, keep reconciliation unknown with no effects. At the exact expiry reject the same event/grant. | keeps X reconciliation unknown until a fresh grant and refuses it at expiry | `now < grant.expiresAt` → `now <= grant.expiresAt`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L116) |
| Given a claimed conversion whose signed POST is in flight when its injected deadline expires, retain an unknown receipt tied to the existing claim. | returns X conversion delivery unknown after the outbound deadline | `if (!response.ok) return response.error.code === "forbidden" ? response : unknown();` → `if (!response.ok) return response;`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, …(1) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L129) |

#### `commands.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given opaque cursors with reserved URL characters, encode exact round-trippable cursor values as a scoped GET including drafts. | round trips opaque X cursors as query data | `if (command.cursor) query.set("cursor", command.cursor);` → `if (command.cursor) query.set("cursor", encodeURIComponent(command.cursor));`. **RED** AssertionError: expected { …(3) } to deeply equal { …(3) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L18) |
| Given a canonical ad-group entity request, encode line_item_ids and include deleted results so the scoped catalog can reconcile. | binds X ad-group filters to the line-item endpoint | `ad_group: "line_item_ids"` → `ad_group: "ad_group_ids"`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L33) |

#### `reporting.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given an account TOTAL result including unsolicited spend/clicks and exact count text, project only the supported impressions. | preserves account impressions while leaving unsupported X totals null | `clicks: "clicks" in m ? m.clicks?.[0] ?? null : null` → `clicks: "clicks" in m ? m.clicks?.[0] ?? null : 0`. **RED** AssertionError: expected { ok: true, value: { …(10) } } to deeply equal { ok: true, value: { …(10) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L41) |
| Given identical requested TOTAL metrics and a foreign account echo, reject the batch rather than re-label it. | rejects an X report with a different account echo | `if (p.account_id !== undefined && p.account_id !== required.accountId) return false;` → `if (p.account_id === undefined) return false;`. **RED** AssertionError: expected { ok: true, value: { …(10) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L51) |
| Given a valid two-day report with explicit nulls and an omitted metric, preserve zero for null cells, null for unavailable clicks, and exact micros. | keeps X daily null cells distinct from omitted metrics | `return required.values?.[required.index] ?? "0";` → `return required.values?.[required.index] ?? null;`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L57) |
| Given a requested active campaign window and returned inverted activity, reject the page. Accept an equal start/end as a boundary event. | rejects X activity intervals whose end precedes their start | `Date.parse(item.activity_end_time) < Date.parse(item.activity_start_time)` → `Date.parse(item.activity_end_time) <= Date.parse(item.activity_start_time)`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(2) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L192) |
| Given account-bound promoted tweets with verified parents and an unsolicited ID, reject the whole page. A subsequent filtered response keeps the parent and cursor. | rejects an unsolicited X ad outside the requested entity set | `if (required.requestedIds && parsed.data.data.some(item => !required.requestedIds!.includes(item.id))) return invalidReport();` → `if (required.requestedIds && parsed.data.data.every(item => !required.requestedIds!.includes(item.id))) return invalidReport();`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L209) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given user and account rate-limit headers in a successful response, return only the account triplet. Malformed account values produce null on the next response. | prefers complete X account throttling and rejects partial account headers | `h.has("x-account-rate-limit-limit")` → `h.has("x-account-rate-limit-capacity")`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L169) |
| Given 429 with private text and then a valid request, expose limit_exceeded first and a complete parsed HTTP response on a second explicit call. | keeps X throttling errors redacted before a caller retries | `429: "limit_exceeded"` → `429: "unavailable"`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L179) |
| Given UTF-8 JSON exactly at and one byte beyond a transport input cap, decode the first and reject the second. | enforces the X JSON input cap in bytes at the exact boundary | `Buffer.byteLength(serialized) > (required.maxBytes ?? 65536)` → `serialized.length > (required.maxBytes ?? 65536)`. **RED** AssertionError: expected { ok: true, value: '界' } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/x-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L186) |

### yandex-direct

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given saved IDs and independent account proof with a different currency, retain unknown references without hierarchy reads. Valid proof on a second call recovers the campaign only. | refuses Yandex DRAFT recovery when the account reports a different currency | `Currency: configuration.currency })` → `Currency: row.data.Clients[0].Currency })`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L128) |
| Given an otherwise valid DRAFT plan whose account differs from the server binding, return conflict before credentials and never checkpoint or dispatch. | refuses Yandex creation when the approved plan belongs to a different account | `plan.accountId !== configuration.accountId \|\| plan.currency !== configuration.currency` → `plan.currency !== configuration.currency`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L219) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given verified Moscow calendar boundaries and a seeded RUB budget, translate exact micros and preserve fixed non-serving inventory. | converts Yandex local midnight and weekly budget into exact DRAFT fields | `required.epoch + 10800000).toISOString()` → `required.epoch).toISOString()`. **RED** AssertionError: expected { status: 'DRAFT', …(2) } to deeply equal { status: 'DRAFT', …(2) }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L106) |
| Given the largest representable weekly RUB minor amount and one greater, preserve exact micros for one and return limit_exceeded for the other. | rejects Yandex weekly spend one minor unit above the exact micros limit | `micros > BigInt(Number.MAX_SAFE_INTEGER)` → `micros > BigInt(Number.MAX_SAFE_INTEGER) + 10000n`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L121) |

#### `commands.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given connected and agency account commands, encode their distinct v501 endpoints, field selections, and pagination. | keeps Yandex connected discovery separate from agency pagination | `command.view === "agency" ? "agencyclients" : "clients"` → `command.view === "agency" ? "clients" : "clients"`. **RED** AssertionError: expected { …(4) } to deeply equal { …(4) }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L18) |
| Given seeded decimal IDs including the maximum safe integer, request those exact numbers with bound login and explicit paging. | keeps Yandex campaign IDs exact on the wire | `command.ids.map(Number)` → `command.ids.map(id => Number(id) + 1)`. **RED** AssertionError: expected { …(4) } to deeply equal { …(4) }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L33) |
| Given a filtered campaign response with equal or lower continuation and then an advancing continuation, reject stale pages and retain the exact valid continuation and projected rows. | rejects nonprogressing Yandex offsets without poisoning the next decode | `limitedBy <= command.offset` → `limitedBy < command.offset`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L48) |

#### `reporting.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a campaign report with filters and page bounds, encode stable ordered fields, no VAT/discount, and exact requested IDs. | orders Yandex campaign TSV by date then requested campaign ID | `SortOrder: "ASCENDING"` → `SortOrder: "DESCENDING"`. **RED** AssertionError: expected { params: { …(10) } } to deeply equal { params: { …(10) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L58) |
| Given a full CRLF campaign page at the max offset, preserve large integer strings and report incompleteness with a null continuation. | preserves exact Yandex TSV counters when the offset cap prevents continuation | `next <= 1000000 ? next` → `next <= 1000001 ? next`. **RED** AssertionError: expected { ok: true, value: { …(14) } } to deeply equal { ok: true, value: { …(14) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L68) |
| Given a valid seeded collection and then one repeated campaign/date at the end, retain all original values and refuse the duplicate batch. | rejects the entire Yandex TSV page when a campaign day repeats | `if (keys.has(key)) return invalid();` → `if (false && keys.has(key)) return invalid();`. **RED** AssertionError: expected { ok: true, value: { …(14) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L77) |
| Given an account report with requested headers and no rows, preserve account/currency provenance and no-data status without inferring zero metrics. | labels a header-only Yandex account report as no-data access unconfirmed | `rows.length ? "reported" : "no_data_access_unconfirmed"` → `rows.length ? "reported" : "reported"`. **RED** AssertionError: expected { ok: true, value: { …(14) } } to deeply equal { ok: true, value: { …(14) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L210) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a Yandex report HTTP 429 and later 200, expose a typed redacted limit error and return exact TSV bytes for the new read. | redacts Yandex HTTP throttling and permits a subsequent read | `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L151) |
| Given correct account ID with wrong representative login followed by matching proof, refuse the first and decode the second’s currency exactly. | requires exact Yandex login and account proof before trusting currency | `account.ClientId !== accountId \|\| account.Login !== credential.clientLogin` → `account.ClientId !== accountId`. **RED** AssertionError: expected { ok: true, value: 'KZT' } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L165) |
| Given a pending fetch, expiry of the injected 15-second signal ends the fetch and returns a redacted transport failure. | stops a pending Yandex transport at its injected deadline | `createDeadline?.({ milliseconds: 15000 })` → `createDeadline?.({ milliseconds: 14000 })`. **RED** AssertionError: expected { aborted: true, budget: 14000 } to deeply equal { aborted: true, budget: 15000 }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L179) |
| Given a queued 202 report and a retryIn hint, return a redacted unavailable outcome, without polling for a report. | keeps queued Yandex reports unavailable without implicit polling | `if (response.status !== 200) { await response.body?.cancel(); return httpFailure` → `if (response.status !== 200 && response.status !== 202) { await response.body?.cancel(); return httpFailure`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/yandex-direct/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L196) |

### vk-ads

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given empty and populated approval candidates, produce schema validation errors. | refuses every VK deployment plan | `campaignDeploymentPlanSchema = z.never()` → `campaignDeploymentPlanSchema = z.unknown()`. **RED** AssertionError: expected null to deeply equal [ 'invalid_type' ]. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L24) |
| Given previously aborted options, both creation and recovery return cancelled before touching opaque inputs. | honors cancellation for both parked VK deployment operations | `optional?.signal?.aborted ? "cancelled" : "unavailable"` → `optional?.signal?.aborted ? "unavailable" : "unavailable"`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L31) |
| Given valid-looking IDs and a new operation ID after unavailable, both attempts remain unavailable with no broker or fetch effects. | holds VK creation and readback across repeated operations | `optional?.signal?.aborted ? "cancelled" : "unavailable"` → `optional?.signal?.aborted ? "cancelled" : "invalid_input"`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L39) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given unresolved neutral campaign input, return non-retryable unavailable without traversing intent. | holds VK translation without reading opaque input | `code: "unavailable", message: "VK campaign translation requires verified operation evidence"` → `code: "invalid_input", message: "VK campaign translation requires verified operation evidence"`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L17) |

#### `ports.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a typed broker that serves only its exact account binding, receive token discovery for that binding and propagate a subsequent redacted broker denial. | retains the VK port binding across discovery and a blocked campaign read | `transport.ts` `dependencies.credentials.access(binding, optional)` → `dependencies.credentials.access({ ...binding, accountId: null }, optional)`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L79) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given an admitted identity response held in flight across a workspace change, refuse the page before its guarded fetch. | denies the campaign page after the workspace changes during identity lookup | `&& required.first.scope.workspaceId === required.second.scope.workspaceId` → *removed*. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L52) |
| Given an expired sealed token then a replacement, expose expiry first and decode identity with the stored replacement on the next call. | makes a new VK credentials request after recovery from an expired token | `required.now >= required.token.expiresAt` → `required.now > required.token.expiresAt`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L71) |
| Given a correctly routed discovery read whose body is pending at deadline abort, cancel the stream and report expiry using the same operation context. | returns VK expiry when the deadline ends during a pending body read | `else if (deadline?.aborted) result = failure({ code: "expired" });` → `else if (deadline?.aborted) result = failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L93) |

### naver-ads

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given an admitted paused deployment, cancellation returns cancelled and an explicit repeat remains unavailable for unverified creation. | refuses parked Naver creation on retry after cancellation | `return failure({ code: "cancelled" });` → `return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L52) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given plausible neutral traffic intent and claimed deployment evidence, return the fixed prerequisite refusal with no executable plan. | refuses Naver launch translation despite caller-supplied schedule evidence | `error: { code: "not_implemented", message: pausedLaunchUnavailableReason` → `error: { code: "unavailable", message: pausedLaunchUnavailableReason`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L45) |

#### `commands.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given seeded documented page sizes and cursor IDs, send the exact NEXT search parameters. A fresh request omits the prior cursor. | preserves explicit Naver NEXT cursor across campaign requests | `selector: "NEXT"` → `selector: "PREVIOUS"`. **RED** AssertionError: expected [ '/ncc/campaigns', …(1) ] to deeply equal [ '/ncc/campaigns', …(1) ]. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L17) |
| Given an inclusive report, send only impCnt, clkCnt, and salesAmt with exact calendar labels. | prepares the fixed Naver all-days statistic fields and KST range | `timeIncrement: "allDays"` → `timeIncrement: "1"`. **RED** AssertionError: expected [ '/stats', …(1) ] to deeply equal [ '/stats', …(1) ]. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L31) |
| Given independent leap-day and rollover boundaries, accept an exact 31-day request and refuse one day longer. | accepts exactly 31 inclusive Naver days across a month boundary | `days < 31` → `days <= 31`. **RED** AssertionError: expected true to be false. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L38) |

#### `reporting.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a foreign campaign result then the exact bound campaign, reject the first and preserve VAT-inclusive KRW/KST metadata and exact summary values on retry. | refuses a foreign Naver summary before returning valid KRW totals | `if (parsed.data.data.some(row => row.id !== required.command.campaignId)) return invalid();` → `if (parsed.data.data.some(row => row.id.length === 0)) return invalid();`. **RED** AssertionError: expected { ok: true, value: { …(10) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L65) |
| Given daily source integer text and a same-account observation, preserve exact micros, zero impressions, null clicks, and documented conversion units. | preserves exact Naver daily micros and explicit nulls | `clicks: item.clkCnt ?? null` → `clicks: item.clkCnt ?? "0"`. **RED** AssertionError: expected { ok: true, value: [ { …(3) } ] } to deeply equal { ok: true, value: [ { …(3) } ] }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L80) |
| Given a valid parent and a mixed batch containing one foreign ad group, reject the entire batch while a subsequent valid call retains lineage. | rejects Naver ad observations assigned to a different ad group | `parent?.grain !== "ad_group" \|\| wire.nccAdgroupId !== parent.vendorAdGroupId \|\| !wire.nccAdId` → `parent?.grain !== "ad_group" \|\| !wire.nccAdId`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L87) |
| Given complete and incomplete review observations of the same approved hierarchy, report active only for the complete case. | projects eligible Naver delivery as unknown until review evidence is complete | `!required.complete \|\| wire.status !== "ELIGIBLE"` → `wire.status !== "ELIGIBLE"`. **RED** AssertionError: expected { …(3) } to deeply equal { …(3) }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L97) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a checked JSON body, preserve designated numeric lexemes including unsafe integer and fractional tokens while leaving other safe values numeric. | preserves selected Naver numeric tokens before JSON rounding | `if (optional?.numericTextKeys) return parseExactIntegerJson` → `if (optional?.numericTextKeys?.length === 0) return parseExactIntegerJson`. **RED** AssertionError: expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L108) |
| Given a 429 and independent subsequent 200, return a typed limit error then decode the campaign for the bound delegated customer. | returns Naver throttling before a fresh signed read succeeds | `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L116) |
| Given native-style pending fetch rejection after caller abort, return cancelled rather than unavailable. | keeps a Naver caller-aborted fetch distinct from a network failure | `if (options?.signal?.aborted) result = failure({ code: "cancelled" });` → `if (options?.signal?.aborted) result = failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/naver-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L133) |

### kakao-ads

#### `commands.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given seeded in-range page numbers from account discovery, encode the exact v4 discovery GET URL without account binding. | encodes Kakao discovery pages independently of the configured account | `page: String(command.page ?? 0)` → `page: String(command.page ?? 1)`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L14) |
| Given a canonical report command, produce the precise account-scoped v4 query and no campaign-level fallback. | encodes Kakao account reports with the bound account and BASIC daily metrics | `metricsGroup: "BASIC"` → `metricsGroup: "VIDEO"`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L25) |
| Given ON and OFF selectors and an omitted selector on a subsequent call, encode their exact query/absence and retain the account binding. | encodes Kakao campaign configuration only when supplied | `"?config=" + command.config` → `"?status=" + command.config`. **RED** AssertionError: expected { …(2) } to deeply equal { …(2) }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L31) |

#### `ports.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a broker that accepts only the bound connection/account pair, decode the campaign list without retaining unconsumed provider fields. | uses the configured account when resolving Kakao custody | `transport.ts` `accountId: prepared.configuration.accountId }, optional)` → `accountId: null }, optional)`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(2) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L110) |

#### `reporting.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given one day repeated in compact and hyphenated formats, reject the entire batch as protocol_mismatch. | rejects duplicate Kakao days spelled in different vendor formats | `rows.map(item => item.start.replaceAll("-", ""))` → `rows.map(item => item.start)`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L40) |
| Given an in-window no-data range, retain its date bytes and empty metrics. Reject the same range containing metrics for a DAY report. | accepts empty Kakao ranges and rejects populated multi-day rows | `return Object.keys(required.item.metrics).length === 0 \|\| start === end;` → `return Object.keys(required.item.metrics).length === 0 \|\| start <= end;`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L46) |
| Given seeded offsets across month/year/leap boundaries, 31 inclusive days parse while the next day, rollover dates and inverted ranges fail. | bounds Kakao dates to 31 inclusive Gregorian days | `duration <= 30 * 86400000` → `duration <= 31 * 86400000`. **RED** AssertionError: expected true to be false. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L55) |
| Given the instant before and at KST midnight, the same end date changes from today to eligible. | switches the Kakao reporting day at 15:00 UTC | `required.now + 9 * 3600000` → `required.now + 8 * 3600000`. **RED** AssertionError: expected false to be true. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L71) |
| Given a page starting with a valid row and ending with a differently bound account, return a redacted forbidden error for the entire report. | refuses a Kakao report containing a foreign account | `item.dimensions.ad_account_id !== undefined && item.dimensions.ad_account_id !== required.accountId` → `item.dimensions.ad_account_id === undefined`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L138) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given HTTP 400 with code -10 then a valid fixed campaign response, return redacted limit_exceeded and decode a subsequent campaign read. | maps Kakao business throttle code and allows an explicit second read | `error.data.code === -10` → `error.data.code === -11`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L77) |
| Given a broker expiry equal to now, redact expiry. An otherwise identical unexpiring business token is accepted by the next check. | preserves credential expiry at the exact Kakao clock boundary | `parsed.data.expiresAt <= required.now` → `parsed.data.expiresAt < required.now`. **RED** AssertionError: expected { ok: true, value: 'business-token' } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L92) |
| Given valid JSON structure containing invalid UTF-8 in a string, return protocol_mismatch and discard the whole provider response. | rejects malformed UTF-8 in a Kakao success payload | `Buffer.concat(chunks).toString("utf8")` → `new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))`. **RED** Error: Expect test to fail. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L100) |
| Given a pending native-style body and an expired injected deadline, release the stream lock and expose redacted unavailable. | ends Kakao reads on the injected deadline during the response body | `createDeadlineSignal?.({ timeoutMs: 15000 })` → `createDeadlineSignal?.({ timeoutMs: 16000 })`. **RED** AssertionError: expected { locked: false, budget: 16000 } to deeply equal { locked: false, budget: 15000 }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L124) |
| Given a campaign OFF selector then caller mutation while waiting for custody, dispatch the original bound OFF request and decode its matching payload. | retains the original Kakao command when the input changes during custody | `request: encodeKakaoCommand({ command: invocation.data.command, accountId: configuration.data.accountId }) } };` → `get request() { return encodeKakaoCommand({ command: required.input.command, accountId: configuration.data.accountId }); } } };`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(2) } }. [test](../content/agent-plugins/kakao-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L146) |

### line-ads

#### `campaign-deployment.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a valid TW plan, admitted binding, and saved IDs, return a typed unavailable for creation and recovery before any credentials, checkpoint, or request. | refuses LINE Management deploy and recovery while regional evidence is parked | `!verifiedDeploymentCountries.includes(configuration.country)` → `verifiedDeploymentCountries.includes(configuration.country)`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L16) |

#### `campaign-translation.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given seeded UTC seconds near midnight and verified TW/TH metadata, preserve each exact instant and explicit timezone offset in the plan. | preserves LINE local offsets across Taiwan and Thailand date rollover | `required.timezone === "Asia/Taipei" ? 8 : 7` → `required.timezone === "Asia/Taipei" ? 7 : 8`. **RED** AssertionError: expected false to deeply equal [ 1792861200000, '+08:00', …(2) ]. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L36) |
| Given a correctly scoped Taiwan plan and a differently denominated bid, reject with conflict and allow a fresh matching bid to produce the fixture plan. | refuses a LINE bid denominated in another currency | `&& resolved.bid.currency === resolved.currency` → *removed*. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L54) |

#### `ports.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a connection with null account and a broker returning an independent group key, read the exact group URL, pass the caller signal, and preserve the returned account/currency. | uses account-free LINE custody to discover only its authenticated group | `transport.ts` `accountId: prepared.configuration.accountId }, optional)` → `accountId: "123" }, optional)`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L60) |

#### `reporting.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a scoped report page with one foreign currency followed by the correct one, reject the first and preserve exact local money/date/page metadata on the second. | rejects LINE report rows whose currency disagrees with the binding | `item.statistics.currency !== required.configuration.currency` → `item.statistics.currency === required.configuration.currency`. **RED** AssertionError: expected { ok: true, value: { …(13) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L78) |
| Given a complete page at index 10000 with more vendor items, keep the page and report the local continuation cap explicitly. | reports LINE pagination truncation at the last allowed page | `p.page === 10000 && p.page * p.size < p.totalElements` → `p.page > 10000 && p.page * p.size < p.totalElements`. **RED** AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(4) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L91) |
| Given an ad-grain CSV with full parent IDs and large, zero, and blank metrics, keep exact count data and a fully scoped parent hierarchy. | projects LINE CSV lineage and preserves missing versus zero metrics | `vendorAdGroupId: ids[1], vendorAdId: ids[2]` → `vendorAdGroupId: ids[2], vendorAdId: ids[1]`. **RED** AssertionError: expected [ { day: '2026-10-20', …(2) }, …(1) ] to deeply equal [ { day: '2026-10-20', …(2) }, …(1) ]. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L101) |
| Given a status response missing one requested ID and echoing two with differing evidence, keep requested order, project statuses and explicit incomplete coverage. | reports unknown LINE campaigns in the original request order | `const campaigns = required.ids.map(vendorCampaignId` → `const campaigns = ids.map(vendorCampaignId`. **RED** AssertionError: expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L114) |
| Given a valid campaign status containing the provider reason toString, retain unknown with no fabricated disapproval description. | keeps unknown LINE reason codes from becoming disapprovals | `};` → `}; Object.setPrototypeOf(rejectionReasons, null);`. **RED** Error: Expect test to fail. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L197) |

#### `transport.ts`

| Given state or input → expected outcome | Test | Applied one-line mutation → observed red |
| --- | --- | --- |
| Given a pending custody request whose live account changes, reject the first attempt before egress, then use the new account and operation ID on an explicit call. | rejects a LINE account rebind while credentials are in flight | `if (!current(required)) return failure({ code: "forbidden" });` → `if (!current(required)) return failure({ code: "conflict" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L128) |
| Given a pending signed request, expiry of the injected signal returns unavailable without claiming caller cancellation. | treats the LINE request deadline as unavailable | `&& !callerAborted ? failure({ code: "unavailable" })` → `&& !callerAborted ? failure({ code: "expired" })`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L149) |
| Given HTTP 429 and then the expected signed campaign response, return redacted limit_exceeded then capture the normalized page. | maps LINE throttling before an explicit fresh request succeeds | `case 429: return failure({ code: "limit_exceeded" });` → `case 429: return failure({ code: "unavailable" });`. **RED** AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L172) |
| Given a valid JSON object containing malformed UTF-8 in the campaign name, reject the complete page with protocol_mismatch. | rejects invalid UTF-8 in LINE campaign JSON | `Buffer.concat(chunks).toString("utf8")` → `new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))`. **RED** Error: Expect test to fail. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L185) |
| Given an exact-size UTF-8 payload, return a serialized copy. On the next invocation one byte above the cap, return limit_exceeded. | keeps LINE bounded JSON independent of later caller changes | `json === undefined \|\| Buffer.byteLength(json) > 65536` → `json === undefined \|\| json.length > 65536`. **RED** AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }. [test](../content/agent-plugins/line-ads/io.github.ainsep.openmarketing/tests/adapter.tdd-1201.test.ts#L205) |

### VK baseline manifest test

Given the checked-in VK manifest, the existing admission, declared capability, fingerprint, and tool assertions now include the exact display name `VK Ads`. Temporarily changing `plugin.json` to `VK Marketing` made the existing test fail on the display-name diff. [Manifest test](../content/agent-plugins/vk-ads/io.github.ainsep.openmarketing/tests/manifests.test.ts#L12)

## Limits and handoff

- VK, Kakao and LINE `ports.ts` consist of interfaces and type exports. Their broker bindings have runtime contract tests through the consuming adapters. V8 reports zero executable lines and one synthetic module-load branch per file.
- The real LINE Management create and reconciliation bodies sit behind an empty verified-country set. The new tests exercise the actual unmocked refusal. The baseline fixture suite already uses its own mocked regional evidence for post-gate sequencing. VK paused creation and recovery and Naver paused creation are parked at their entry boundaries. Amazon’s canonical capability factory returns an empty registry.
- Validated discriminated unions make exhaustive fallback arms unreachable through supported inputs. The report records residual line and branch gaps. The suites provide synthetic vendor wire and clock coverage. Live vendor entitlements, live credentials, real ad spend, and actual delivery are outside these tests.
- The separately governed AI-Dev-Shop checkout and named start skill were unavailable in this workspace. The fetch used explicit command escalation. The engineering and TDD rules available in `development/COMMON.md` and the task brief governed the changes.
- No migrations or dependency changes were part of this test job. The three expected failures identify product corrections for a later change.
