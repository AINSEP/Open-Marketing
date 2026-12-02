# Messaging and media plugin TDD, December 1

Base revision `81dff70961b37ed7119a4cdd21a6d916391791c5`. Targets are files without a direct import from an existing test or test helper. An index/barrel import can already exercise a target indirectly. Coverage is line / branch.

## Outcome matrix

Each row reads as given the state and input, expect the observable result. Existing suites also run for each plugin.

### twilio-sms

| File | State and input | Observable outcome |
| --- | --- | --- |
| `commands.ts` | Bound account, registered sender or missing sender | URL stays on the fixed Twilio account path, or no request can be constructed |
| `commands.ts` | Matching vendor response with extra fields, or foreign resource | Return the matching projected status, or typed refusal |
| `transport.ts` | Bounded split UTF-8 JSON, empty response, or malformed JSON | Preserve decoded value, or return a redacted typed error |
| `transport.ts` | Timed-out invocation followed by a fresh invocation | First typed failure, then fresh response under current credential and operation |
| `broadcast.ts` | Mixed graphemes across size limits and an oversized single grapheme | Conservative segments, or typed validation failure |
| `broadcast.ts` | Approved SMS with form metacharacters and Unicode | Exact encoded recipient, service, and content reach the endpoint |
| `broadcast.ts` | Transient pricing failure, then new pricing evidence | No early reservation; fresh evidence determines the accepted delivery |
| `broadcast.ts` | Expiry or timeout before/after submission | Reject before egress, or return an uncertain receipt after egress |
| `webhooks.ts` | Signed STOP keywords, other inbound text, known delivery states | Withdrawal, no event, or exact delivery event and recipient |
| `webhooks.ts` | Retry same authenticated callback or receive a different status | Stable retry event ID and status-specific new IDs |
| `webhooks.ts` | Missing/invalid authenticator, malformed form or oversized payload | Typed refusal without events |
| `webhooks.ts` | Broker denial or cancellation, then fresh retry | Refusal followed by successfully authenticated projection |

### whatsapp-business

| File | State and input | Observable outcome |
| --- | --- | --- |
| `commands.ts` | Omitted or bounded page size, foreign keys, invalid vendor ID | Normalize defaults and preserve valid limits, or reject |
| `commands.ts` | Vendor account, sender or template rows with extras | Preserve known IDs and fields, strip provider extras |
| `transport.ts` | Paged read succeeds, then its host deadline expires during body read or a retry succeeds | Fixed Graph resource, typed cancellation, then fresh page |
| `transport.ts` | Empty, oversized, invalid or split UTF-8 body | Redacted typed failure or exact decoded bytes |
| `broadcast.ts` | Approved template with ordered, Unicode parameters or no parameters | Exact WhatsApp request body and authority-bound acceptance |
| `broadcast.ts` | Consent withdrawn, then fresh approved delivery | Fail before POST and allow only a fresh approved request |
| `broadcast.ts` | Timeout during submission | Unknown receipt without a second send |
| `webhooks.ts` | Signed opt-out text/button and non-withdrawal text | Preserve exact withdrawal identity or emit no event |
| `webhooks.ts` | Repeat callback or different withdrawal binding/time | Stable replay identity for the same event, distinct event for changed binding |
| `webhooks.ts` | Signed delivery batch with known and future statuses | Project only known receipts with exact normalized recipient and timestamp |
| `webhooks.ts` | Bad authenticator, oversized body, or denied credentials | Typed refusal without events, with a fresh lookup on retry |

### amazon-ses

| File | State and input | Observable outcome |
| --- | --- | --- |
| `commands.ts` | Well-formed credential and SMTP identity evidence with vendor extras | Exact parsed credentials and projected evidence |
| `commands.ts` | Invalid region, identity or read command override | Schema rejects the configuration or command |
| `transport.ts` | Verified sending identity of each type, DKIM state or verification state | Return readiness only when all required evidence agrees |
| `transport.ts` | Read cancelled or malformed, then a fresh read | Typed error followed by the new exact result |
| `mail.ts` | Approved bulk send with unsubscribe/header/body alternatives | Bind exact SES request to approved content; reject incomplete unsubscribe |
| `mail.ts` | Credential or intent changes while authority waits | Preserve the parsed snapshot for this submission |
| `mail.ts` | Retry-After, definite 4xx, ambiguous failure or timeout | Bounded retry delay, refusal or uncertain receipt |
| `mail.ts` | Signed notification with a current signing certificate, replay or foreign notification | Project stable delivery/bounce/complaint IDs; reject stale certificate or foreign feedback |
| `mail.ts` | Transient certificate fetch failure then valid response | Fail to prime, then verify using the newly vetted certificate |

### resend-email

| File | State and input | Observable outcome |
| --- | --- | --- |
| `commands.ts` | Single domain, first page and later bounded pages | Exact relative GET including permitted cursor/limit |
| `commands.ts` | Invalid limits, overrides or simultaneous domain/cursor | Schema rejects the request |
| `transport.ts` | One domain or page from a bound provider resource | Project exact normalized domain/page or refuse a different provider identity |
| `transport.ts` | Host deadline or malformed body, then successful retry | Redacted failure followed by fresh read |
| `mail.ts` | Valid HTTPS plus mailto unsubscribe and approved bulk body | Exact immutable accepted payload and idempotency key |
| `mail.ts` | Wrong one-click/header pairing or reserved identity header | Typed refusal before provider HTTP |
| `mail.ts` | Provider delay, rejected response, lost response or malformed receipt | Bounded backoff, definitive rejection or unknown acknowledgement |
| `mail.ts` | Signed callback at replay-window boundary, rotated key, or invalid signature | Authenticate only eligible callback and key |
| `mail.ts` | Mixed-case duplicate recipients, hard/soft bounce or unhandled event | Project unique stable per-recipient IDs with the applicable bounce flag, or no event |

### google-business-profile

| File | State and input | Observable outcome |
| --- | --- | --- |
| `posts.ts` | Bound text Update with optional language and vendor receipt | One strict POST to bound location, exact language, normalized status and safe receipt |
| `posts.ts` | Wrong connection, invalid text, bad token or broker error | Typed refusal before POST, with fresh credentials on next invocation |
| `posts.ts` | 400, 429, foreign receipt, partial body, or timeout after dispatch | Definitive typed error or unknown when vendor acceptance is uncertain |
| `posts.ts` | Concurrent publication with changed input | Each submission keeps its own text, credential and receipt |

### google-ads

| File | State and input | Observable outcome |
| --- | --- | --- |
| `campaign-translation.ts` | Matching account, connection, currency, geography, creative, and Search inputs | Map exact micros, IDs, destination and bidding without egress |
| `campaign-translation.ts` | Unsupported overrides, additional ads beyond limit, invalid metadata or binding drift | Typed refusal, and subsequent corrected input can succeed |
| `hosted.ts` | A valid invocation of a parked controlled-plan tool | Return typed unavailability before account binding, credentials, or vendor traffic |
| `conversions.ts` | Supported click and contact identifiers, optional value, and bound action config | Exact Google conversion payload and consent enum, without unapproved fields |
| `conversions.ts` | Authority changes while credential or HTTP wait is pending | Stop before egress, or preserve unknown after uncertain submission |
| `conversions.ts` | Empty/malformed receipt, partial failure, valid receipt | Preserve known refusal/unknown/success category |
| `metrics.ts` | Valid grains and exclusive date boundaries | Exact GAQL fields/resource, one sentinel and half-open interval |
| `metrics.ts` | Normal, paginated, oversize or malformed search envelope | Preserve exact rows with truthful completeness, or typed refusal |
| `metrics.ts` | Decimal ties, numeric limits, supplied/missing fields and account metadata mismatch | Preserve precise values with half-even rounding, or refuse invalid/foreign rows |
| `read-capabilities.ts` | Bound read, unsupported scope, cancelled wait or invalid identifiers | Project report/tracking/status from the correct account or return typed error |
| `read-capabilities.ts` | Halt input matches or differs from current scope/entity binding | Acknowledge a valid stop or fail closed; unknown vendor stop remains unknown |

Type-only `ports.ts` modules and Google Ads `tool-name.ts` erase at runtime. Their callable contracts are exercised through the corresponding adapters. Email Lifecycle and SEO have no namespace source or test suite. OM Playbook has only namespace placeholders. GBP has a post publisher, while no review request builder was found in its namespace.

## Coverage and suite results

V8 instrumentation included every TypeScript source file in each plugin namespace. A temporary Vitest transform registered the two Google suites with Vitest by mapping their `node:test` import to `vitest` at load time. The same transform was used before and after. Both Google suites passed under the package-native Node runner as well. The literal Vitest command reports “No test suite found” for their native test files.

| Plugin | Tests before | Tests after |
| --- | ---: | ---: |
| twilio-sms | 71 | 89 |
| whatsapp-business | 115 | 130 |
| amazon-ses | 83 | 95 |
| resend-email | 72 | 85 |
| google-business-profile | 45 | 49 |
| google-ads | 261 | 284 |

| Plugin | File | Lines before → after | Branches before → after |
| --- | --- | ---: | ---: |
| twilio-sms | `broadcast.ts` | 100% → 100% | 81.72% → 82.97% |
| twilio-sms | `commands.ts` | 100% → 100% | 100% → 100% |
| twilio-sms | `ports.ts` | N/A → N/A | N/A → N/A |
| twilio-sms | `transport.ts` | 100% → 100% | 90.90% → 91.11% |
| twilio-sms | `webhooks.ts` | 100% → 100% | 84.37% → 91.17% |
| whatsapp-business | `broadcast.ts` | 100% → 100% | 89.79% → 90.90% |
| whatsapp-business | `commands.ts` | 100% → 100% | 100% → 100% |
| whatsapp-business | `ports.ts` | N/A → N/A | N/A → N/A |
| whatsapp-business | `transport.ts` | 100% → 100% | 90.98% → 92.06% |
| whatsapp-business | `webhooks.ts` | 100% → 100% | 87.01% → 91.25% |
| amazon-ses | `commands.ts` | 100% → 100% | 100% → 100% |
| amazon-ses | `mail.ts` | 99.28% → 100% | 83% → 85.78% |
| amazon-ses | `ports.ts` | N/A → N/A | N/A → N/A |
| amazon-ses | `transport.ts` | 100% → 100% | 91.11% → 92.78% |
| resend-email | `commands.ts` | 100% → 100% | 100% → 100% |
| resend-email | `mail.ts` | 100% → 100% | 80.32% → 82.94% |
| resend-email | `ports.ts` | N/A → N/A | N/A → N/A |
| resend-email | `transport.ts` | 100% → 100% | 94.52% → 96.05% |
| google-business-profile | `posts.ts` | 97.40% → 100% | 94.54% → 96.61% |
| google-ads | `campaign-translation.ts` | 100% → 100% | 100% → 100% |
| google-ads | `conversions.ts` | 100% → 100% | 90% → 90% |
| google-ads | `hosted.ts` | 100% → 100% | 82.43% → 82.89% |
| google-ads | `metrics.ts` | 100% → 100% | 83.33% → 90.90% |
| google-ads | `read-capabilities.ts` | 99.07% → 99.07% | 86.22% → 88.23% |
| google-ads | `tool-name.ts` | N/A → N/A | N/A → N/A |

## Mutation evidence

Each row records one source edit applied in isolation and reverted after running the named test. RED means Vitest reported that exact test as failed. XPASS means the normal assertion passed after temporarily correcting an established bug, which makes Vitest fail the `it.fails` case. Seeded property tests each run as one named test.

Each specification path below is relative to the plugin namespace’s `tests` folder. A source path is relative to the same namespace’s `src` folder.

### twilio-sms

- **RED** · `requests.tdd-1201.test.ts` · encodes each read on the fixed endpoint for its registered selector
  - `commands.ts:63` changed `${base}/Tollfree/Verifications/` to `${base}/Tollfree/Verification/`.
  - Vitest reported `AssertionError: expected 'https://messaging.twilio.com/v1/Tollf…' to be 'https://messaging.twilio.com/v1/Tollf…' // Object.is equality`.
- **RED** · `requests.tdd-1201.test.ts` · refuses a campaign lookup without its bound brand registration
  - `commands.ts:62` changed `selectors: [c.messagingServiceSid, c.brandSid, c.campaignSid]` to `selectors: [c.messagingServiceSid, c.campaignSid]`.
  - Vitest reported `AssertionError: expected 'https://messaging.twilio.com/v1/Servi…' to be null`.
- **RED** · `requests.tdd-1201.test.ts` · rejects a response whose phone number belongs to a different messaging service
  - `commands.ts:87` changed `"Twilio resource binding mismatch"` to `"Invalid Twilio read response"`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · projects the Twilio account observation without vendor-only fields
  - `commands.ts:25` changed `type: z.enum(["Trial", "Full"]) }),` to `type: z.enum(["Trial", "Full"]) }).passthrough(),`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: true, value: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · decodes a split UTF-8 sequence as one character and releases the response body
  - `transport.ts:153` changed `Buffer.concat(chunks).toString("utf8")` to `chunks.map(chunk => Buffer.from(chunk).toString("utf8")).join("")`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, value: { body: 'Café' } }`.
- **RED** · `requests.tdd-1201.test.ts` · reports a host read timeout and reads a fresh account response on the next operation
  - `transport.ts:112` changed `timeoutMs: 15000` to `timeoutMs: 10000`.
  - Vitest reported `AssertionError: expected 'finished' to be 'started' // Object.is equality`.
- **RED** · `requests.tdd-1201.test.ts` · counts seeded ASCII lengths on both sides of the single-segment cutoff
  - `broadcast.ts:101` changed `required.content.length <= 70` to `required.content.length < 70`.
  - Vitest reported `AssertionError: expected { ok: true, value: 2 } to deeply equal { ok: true, value: 1 }`.
- **RED** · `requests.tdd-1201.test.ts` · refuses a single grapheme too large for a conservative part
  - `broadcast.ts:95` changed `length > 66) return` to `length > 67) return`.
  - Vitest reported `AssertionError: expected { ok: true, value: 1 } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · sends the approved SMS text and recipient unchanged through URL form encoding
  - `broadcast.ts:84` changed `Body: input.message.content` to `Body: input.message.content.replaceAll("+", " ")`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(2) } } to deeply equal { ok: true, value: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · retry after a transient pricing failure submits the intent under the fresh quote
  - `broadcast.ts:145` changed `response.body?.cancel(); return failure({ code: "unavailable" });` to `response.body?.cancel(); return failure({ code: "not_implemented" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · projects each known Twilio status into a distinct replay ID for the recipient
  - `webhooks.ts:87` changed `eventId: p.MessageSid + ":" + p.MessageStatus` to `eventId: p.MessageSid`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · withdraws consent for padded mixed-case opt-out and ignores ordinary inbound text
  - `webhooks.ts:94` changed `p.Body?.trim().toUpperCase()` to `p.Body?.toUpperCase()`.
  - Vitest reported `AssertionError: expected { ok: true, value: { events: [] } } to deeply equal { ok: true, …(1) }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · rejects an oversized webhook before looking up signing credentials
  - `webhooks.ts:32` changed `rawBody.byteLength > 262144` to `rawBody.byteLength > 262145`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · retries after broker denial using fresh credentials for the same signed callback
  - `webhooks.ts:50` changed `if (!envelope.ok) return failure({ code: "unauthenticated" });` to `if (!envelope.ok) return failure({ code: "invalid_input" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · rejects a signed delivery callback missing a recognized vendor status
  - `webhooks.ts:89` changed `return event.success ? [event.data] : null;` to `return event.success ? [event.data] : [];`.
  - Vitest reported `AssertionError: expected { ok: true, value: { events: [] } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · preserves an uncertain SMS outcome after the POST deadline and does not resend the same key
  - `broadcast.ts:167` changed `return attempted ? unknown({ deliveryId: input.deliveryId }) : failure({ code: "cancelled" });` to `return attempted ? failure({ code: "unavailable" }) : failure({ code: "cancelled" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(2) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · authenticates all decoded fields in sorted order across equivalent form encodings
  - `webhooks.ts:68` changed `Object.keys(required.parameters).sort().map` to `Object.keys(required.parameters).map`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, …(1) }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · rejects a signed request when its callback credential has reached expiry
  - `webhooks.ts:59` changed `card.expiresAt <= required.dependencies.clock.now({})` to `card.expiresAt < required.dependencies.clock.now({})`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }`.

### whatsapp-business

- **RED** · `requests.tdd-1201.test.ts` · normalizes the omitted Graph page size and preserves seeded valid page sizes
  - `commands.ts:8` changed `max(100).default(100)` to `max(100).default(50)`.
  - Vitest reported `AssertionError: expected { kind: 'list_templates', limit: 50 } to deeply equal { kind: 'list_templates', limit: 100 }`.
- **RED** · `requests.tdd-1201.test.ts` · rejects a page above the Graph read limit
  - `commands.ts:8` changed `max(100).default(100)` to `max(101).default(100)`.
  - Vitest reported `AssertionError: expected { kind: 'list_templates', limit: 101 } to deeply equal [ { code: 'too_big', …(1) } ]`.
- **RED** · `requests.tdd-1201.test.ts` · preserves a Graph account ID beyond JavaScript integer precision
  - `commands.ts:21` changed `accountSchema = z.object({ id: vendorIdSchema,` to `accountSchema = z.object({ id: vendorIdSchema.transform(value => String(Number(value))),`.
  - Vitest reported `AssertionError: expected { id: '9007199254740992', …(1) } to deeply equal { id: '9007199254740993', …(1) }`.
- **RED** · `requests.tdd-1201.test.ts` · keeps the Graph cursor opaque on a timed-out read and fresh retry
  - `transport.ts:102` changed `query.set("after", command.after)` to `query.set("after", encodeURIComponent(command.after))`.
  - Vitest reported `AssertionError: expected 'finished' to be 'reading' // Object.is equality`.
- **RED** · `requests.tdd-1201.test.ts` · reports an empty Graph response as an invalid protocol response
  - `transport.ts:160` changed `if (!required.response.body) return failure({ code: "protocol_mismatch" });` to `if (!required.response.body) return failure({ code: "unavailable" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · submits ordered template text unchanged, including Unicode and form metacharacters
  - `broadcast.ts:54` changed `input.message.template.bodyParameters.map(text => ({ type: "text", text }))` to `input.message.template.bodyParameters.toReversed().map(text => ({ type: "text", text }))`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(2) } } to deeply equal { ok: true, value: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · uses an empty components array for a template without body parameters
  - `broadcast.ts:54` changed `})) }] : [] } });` to `})) }] : undefined } });`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(2) } } to deeply equal { ok: true, value: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · preserves the timed-out submission as unknown on a second call with the same key
  - `broadcast.ts:142` changed `return attempted ? unknown({ deliveryId: input.deliveryId }) : failure({ code: "cancelled" });` to `return attempted ? failure({ code: "unavailable" }) : failure({ code: "cancelled" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: true, value: { …(2) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · projects the full signed WhatsApp delivery state sequence and skips an unknown status
  - `webhooks.ts:91` changed `Number(s.timestamp) * 1000` to `Number(s.timestamp)`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · binds a replayed phone-less preference exactly to its identity and vendor time
  - `webhooks.ts:103` changed `p.category, p.value, p.timestamp` to `p.category, p.value`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: true, …(1) }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · validates the signed maximum timestamp before returning a delivery event
  - `webhooks.ts:13` changed `Number(value) <= 253402300799` to `Number(value) <= 253402300800`.
  - Vitest reported `AssertionError: expected { ok: true, …(1) } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · does not carry broker denial across a retry of a signed webhook
  - `webhooks.ts:58` changed `if (!envelope.ok) return failure({ code: "unauthenticated" });` to `if (!envelope.ok) return failure({ code: "invalid_input" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `requests.tdd-1201.test.ts` · honors consent withdrawal while pricing is pending and accepts a fresh approved request
  - `broadcast.ts:58` changed `return outcome;` to `return !outcome.ok && outcome.error.code === "forbidden" ? failure({ code: "unavailable" }) : outcome;`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · authenticates the exact signed WhatsApp bytes before permitting projection
  - `webhooks.ts:45` changed `if (!authentic({ rawBody: required.rawBody, signature: required.headers["x-hub-signature-256"], secret: binding.value.appSecret })) return failure({ code: "unauthenticated" });` to `if (!authentic({ rawBody: required.rawBody, signature: required.headers["x-hub-signature-256"], secret: binding.value.appSecret })) return failure({ code: "forbidden" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `webhook-events.tdd-1201.test.ts` · normalizes a signed button payload withdrawal while preserving the vendor message identity
  - `webhooks.ts:110` changed `[m.button?.text, m.button?.payload]` to `[m.button?.text]`.
  - Vitest reported `AssertionError: expected { ok: true, value: { events: [] } } to deeply equal { ok: true, …(1) }`.

### amazon-ses

- **RED** · `delivery.tdd-1201.test.ts` · retains the SES unlimited quota sentinel and strips unconsumed provider fields
  - `commands.ts:28` changed `z.union([count, z.literal(-1)])` to `count`.
  - Vitest reported `ZodError: [`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses a nonstandard SES region at both credential and configuration boundaries
  - `commands.ts:5` changed `il|mx)-` to `il|mx|cn)-`.
  - Vitest reported `AssertionError: expected { …(3) } to deeply equal [ [ 'region' ] ]`.
- **RED** · `delivery.tdd-1201.test.ts` · requires domain verification and successful enabled DKIM before readiness
  - `transport.ts:155` changed `data.DkimAttributes.Status === "SUCCESS"` to `data.DkimAttributes.Status !== "FAILED"`.
  - Vitest reported `AssertionError: expected true to be false // Object.is equality`.
- **RED** · `delivery.tdd-1201.test.ts` · reads a fresh identity after a malformed SES identity response
  - `transport.ts:146` changed `dkimTokens: data.DkimAttributes?.Tokens ?? []` to `dkimTokens: []`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(3) } } to deeply equal { ok: true, value: { …(3) } }`.
- **RED** · `delivery.tdd-1201.test.ts` · projects signed SES deliveries with stable IDs and normalized recipient deduplication
  - `mail.ts:323` changed `detail.recipients.map(r => r.toLowerCase())` to `detail.recipients`.
  - Vitest reported `AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]`.
- **RED** · `delivery.tdd-1201.test.ts` · uses only the complaint recipients from the signed complaint notification
  - `mail.ts:335` changed `kind: "complained" as const` to `kind: "bounced" as const`.
  - Vitest reported `AssertionError: expected [ { workspaceId: 'workspace', …(7) } ] to deeply equal [ { workspaceId: 'workspace', …(7) } ]`.
- **RED** · `delivery.tdd-1201.test.ts` · retries certificate preparation after a provider outage before accepting feedback
  - `mail.ts:288` changed `response.body?.cancel(); return feedbackFailure({ code: "unavailable" });` to `response.body?.cancel(); return feedbackFailure({ code: "unauthenticated" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `delivery.tdd-1201.test.ts` · sends the exact approved SES content even when the caller edits the original while authority waits
  - `mail.ts:179` changed `ReplyToAddresses: m.replyTo ? [format({ address: m.replyTo })] : undefined,` to `ReplyToAddresses: undefined,`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(3) } to deeply equal { ok: true, …(2) }`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses mailto-only bulk unsubscribe before provider submission
  - `mail.ts:139` changed `&& urls.some(url => url.protocol === "https:");` to `&& urls.some(url => url.protocol === "mailto:");`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(3) } to deeply equal { ok: false, retryable: false, …(2) }`.
- **RED** · `delivery.tdd-1201.test.ts` · honors the SES HTTP-date Retry-After and accepts a later explicitly approved attempt
  - `mail.ts:197` changed `Date.parse(header ?? "") - required.now` to `Date.parse(header ?? "")`.
  - Vitest reported `AssertionError: expected { ok: false, …(4) } to deeply equal { ok: false, …(4) }`.
- **RED** · `delivery.tdd-1201.test.ts` · treats the host mail timeout after SES submission as uncertain
  - `mail.ts:174` changed `unknown: attempted` to `unknown: false`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(2) } to deeply equal { ok: false, retryable: false, …(3) }`.
- **RED** · `delivery.tdd-1201.test.ts` · returns the caller cancellation when it interrupts an in-flight SES account read
  - `transport.ts:90` changed `if (optional?.signal?.aborted) return failure({ code: "cancelled" });` to `if (optional?.signal?.aborted) return failure({ code: "unavailable" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.

### resend-email

- **RED** · `delivery.tdd-1201.test.ts` · maps seeded list page sizes and an opaque UUID cursor to the exact read path
  - `commands.ts:29` changed `"&after=" + command.after` to `"&cursor=" + command.after`.
  - Vitest reported `AssertionError: expected { method: 'GET', …(1) } to deeply equal { method: 'GET', …(1) }`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses a domain detail and page cursor on the same command
  - `commands.ts:10` changed `!value.domainId || !value.after` to `!value.domainId || !!value.after`.
  - Vitest reported `AssertionError: expected { kind: 'domain_status', …(3) } to deeply equal [ 'custom' ]`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses foreign domain evidence and projects fresh matching evidence on retry
  - `transport.ts:108` changed `domains[0]?.id !== command.domainId` to `domains[0]?.id === command.domainId`.
  - Vitest reported `AssertionError: expected { ok: true, value: { …(4) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `delivery.tdd-1201.test.ts` · preserves the Resend read outcome when telemetry throws after projection
  - `transport.ts:118` changed `} catch { /* Host audit remains authoritative. */ }` to `} catch (error) { throw error; }`.
  - Vitest reported `Error: synthetic observer outage`.
- **RED** · `delivery.tdd-1201.test.ts` · delivers the frozen approved Resend request when the original changes while waiting
  - `mail.ts:119` changed `Object.freeze(input.message);` to `Object.seal(input.message);`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(2) } to deeply equal { ok: true, …(2) }`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses a reserved MIME header even when the unsubscribe pair is valid
  - `mail.ts:98` changed `mime-version|content-.*` to `mime-version|content-type`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(3) } to deeply equal { ok: false, retryable: false, …(2) }`.
- **RED** · `delivery.tdd-1201.test.ts` · clamps provider backoff to one day and permits a new explicitly approved attempt
  - `mail.ts:161` changed `Math.min(86400000, Math.max(0, delay))` to `Math.max(0, delay)`.
  - Vitest reported `AssertionError: expected { ok: false, …(4) } to deeply equal { ok: false, retryable: true, …(3) }`.
- **RED** · `delivery.tdd-1201.test.ts` · preserves an uncertain Resend outcome when the host deadline expires after submission
  - `mail.ts:145` changed `unknown: attempted` to `unknown: false`.
  - Vitest reported `AssertionError: expected { ok: false, retryable: false, …(2) } to deeply equal { ok: false, retryable: false, …(3) }`.
- **RED** · `delivery.tdd-1201.test.ts` · authenticates a rotated Svix secret at both replay-window boundaries
  - `mail.ts:191` changed `Number(h["svix-timestamp"])) > 300` to `Number(h["svix-timestamp"])) >= 300`.
  - Vitest reported `AssertionError: expected false to be true // Object.is equality`.
- **RED** · `delivery.tdd-1201.test.ts` · projects stable soft-bounce IDs for unique normalized recipients
  - `mail.ts:206` changed `hardBounce: kind === "bounced" && event.data.bounce?.type === "Permanent"` to `hardBounce: kind === "bounced"`.
  - Vitest reported `AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]`.
- **XPASS** · `delivery.tdd-1201.test.ts` · ignores a signed unsupported event whose name is inherited from Object.prototype
  - `mail.ts:202` changed `if (!kind) return [];` to `if (!Object.hasOwn(kinds, event.type)) return [];`.
  - Vitest reported `Error: Expect test to fail`.
- **RED** · `delivery.tdd-1201.test.ts` · refuses a read with an already expired host deadline and accepts a fresh domain page
  - `transport.ts:70` changed `if (signal.aborted) return failure({ code: "unavailable" });` to `if (signal.aborted) return failure({ code: "cancelled" });`.
  - Vitest reported `AssertionError: expected { ok: false, error: { …(3) } } to deeply equal { ok: false, error: { …(3) } }`.
- **RED** · `delivery.tdd-1201.test.ts` · ignores a verified provider event whose ordinary type has no delivery mapping
  - `mail.ts:202` changed `if (!kind) return [];` to `if (!kind) return { error: "invalid_event" };`.
  - Vitest reported `AssertionError: expected { error: 'invalid_event' } to deeply equal []`.

### google-business-profile

- **RED** · `publish-post.tdd-1201.test.ts` · publishes independent text and credentials when a second Update completes before the first
  - `posts.ts:61` changed `languageCode: call.input.languageCode` to `languageCode: "en"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `publish-post.tdd-1201.test.ts` · reports a broker exception before publishing and reads fresh credentials on explicit retry
  - `posts.ts:66` changed `code: "unavailable", message: "GBP credentials unavailable; reconnect"` to `code: "unauthenticated", message: "GBP credentials unavailable; reconnect"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `publish-post.tdd-1201.test.ts` · returns unknown after the host timeout interrupts an in-flight Update POST
  - `posts.ts:64` changed `if (sent) return { ok: true, value: { status: "unknown" } };` to `if (sent) return failure({ code: "unavailable", message: "GBP publish unavailable" });`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `publish-post.tdd-1201.test.ts` · distinguishes a definite Google rejection from a possibly submitted server error
  - `posts.ts:77` changed `if (response.status >= 500) return { ok: true, value: { status: "unknown" } };` to `if (response.status >= 500) return rejected;`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.

### google-ads

- **RED** · `campaign-binding.tdd-1201.test.ts` · preserves seeded minor units when translating USD, JPY and KWD Search budgets
  - `campaign-translation.ts:80` changed `10n ** BigInt(6 - resolved.currencyExponent)` to `10n ** BigInt(6 - 2)`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · maps country IDs in intent order and binds only the selected advertisement destination
  - `campaign-translation.ts:84` changed `finalUrl: campaign.ads[0].destinationUrl` to `finalUrl: resolved.finalUrl`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · refuses a stale Google target connection and translates after it is corrected
  - `campaign-translation.ts:55` changed `message: "Google target differs from account binding"` to `message: "Google account unavailable"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · refuses unresolved postal geography instead of falling back to country criteria
  - `campaign-translation.ts:117` changed `entry.country === audience.countries[0]` to `entry.country === resolved.locations[1].country`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · refuses target overrides before reading vendor resolution
  - `campaign-translation.ts:49` changed `Object.keys(target.options ?? {}).length > 0` to `Object.keys(target.options ?? {}).length > 1`.
  - Vitest reported `Error: Resolution must stay parked for unsupported targeting`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · refuses a fourth ad before reading vendor resolution
  - `campaign-translation.ts:48` changed `campaign.ads.length > 3` to `campaign.ads.length > 4`.
  - Vitest reported `Error: Resolution must stay parked for an unsupported sequence`.
- **RED** · `campaign-binding.tdd-1201.test.ts` · keeps all five parked Google tools unavailable before reading credential or account facts
  - `hosted.ts:62` changed `if (tool.unavailableReason) return unavailable();` to `if (tool.unavailableReason) return failure({ code: "forbidden", message: tool.unavailableReason });`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · queries each daily metric grain with its exact entity fields and the exclusive end date
  - `metrics.ts:29` changed `AND segments.date < '${input.days.end}'` to `AND segments.date <= '${input.days.end}'`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · retains the first thousand exact rows and marks sentinel and cursor pages incomplete
  - `metrics.ts:43` changed `rows.length <= 1000 && !envelope.nextPageToken` to `rows.length <= 1000`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · refuses a malformed Google pagination token rather than returning a complete empty page
  - `metrics.ts:48` changed `typeof envelope.nextPageToken === "string"` to `typeof envelope.nextPageToken === "number"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · rounds seeded seventh decimal ties to even millionths and preserves omitted values
  - `metrics.ts:57` changed `rounding: "half_even"` to `rounding: "reject"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · retains exact integer text and refuses lossy JSON numbers and noncanonical integers
  - `metrics.ts:63` changed `Number.isSafeInteger(value)` to `Number.isInteger(value)`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · decodes exact partial metrics and uses account-local midnight for complete freshness
  - `metrics.ts:77` changed `coverageCutoff({ end: required.input.days.end, timezone: required.binding.timezone })` to `coverageCutoff({ end: required.input.days.end, timezone: "UTC" })`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · refuses foreign timezone metadata even when account and amounts match
  - `metrics.ts:95` changed `customer.timeZone === binding.timezone` to `typeof customer.timeZone === "string"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · rejects an oversized tracking output and returns a valid tag on the next read
  - `read-capabilities.ts:91` changed `failure({ code: "invalid_input", message: "Invalid Google read output" })` to `failure({ code: "unavailable", message: "Invalid Google read output" })`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · report read refuses a row outside its returning window even when it fits the full requested range
  - `read-capabilities.ts:162` changed `day < days.end` to `day <= days.end`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · a caller timeout discards a late tag response and a changed destination works on a fresh read
  - `read-capabilities.ts:262` changed `url.searchParams.set("om_a", campaignKey.accountId)` to `url.searchParams.set("om_a", campaignKey.vendorCampaignId)`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `conversions.tdd-1201.test.ts` · maps the conversion event ID, bound action, consent and precise value to the exact payload
  - `conversions.ts:183` changed `transactionId: event.eventId` to `transactionId: event.orderRef ?? event.eventId`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `conversions.tdd-1201.test.ts` · refuses a withdrawn conversion after credential wait and allows a fresh grant check on retry
  - `conversions.ts:153` changed `if (!required.isCurrent()) refusal = failure({ code: "forbidden"` to `if (!required.isCurrent()) refusal = failure({ code: "unavailable"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `conversions.tdd-1201.test.ts` · reports a pre-handoff authority exception and retries only when authority is reachable
  - `conversions.ts:143` changed `handedOff ? success({ value: { status: "unknown" } }) : failure` to `!handedOff ? success({ value: { status: "unknown" } }) : failure`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `conversions.tdd-1201.test.ts` · keeps a conversion timeout after the POST uncertain during receipt-less reconciliation
  - `conversions.ts:108` changed `if (!request.receiptId) return success({ value: { status: "unknown" } });` to `if (!request.receiptId) return failure({ code: "unavailable", message: "Receipt missing" });`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `conversions.tdd-1201.test.ts` · preserves accepted evidence while a partial status remains inconclusive
  - `conversions.ts:127` changed `if (entry.requestStatus === "SUCCESS") return true;` to `if (entry.requestStatus === "SUCCESS" || entry.requestStatus === "PARTIAL_SUCCESS") return true;`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.
- **RED** · `metrics.tdd-1201.test.ts` · reports the Google halt as unknown when readback leaves a requested campaign enabled
  - `read-capabilities.ts:49` changed `status: result.value.status === "stopped" ? "acknowledged" : "unknown"` to `status: "acknowledged"`.
  - Vitest reported `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`.

## Expected failure

Resend feedback looks up event kinds through a plain object. A signed unsupported type inherited from `Object.prototype` can produce malformed feedback in place of the expected empty event list. The regression is marked `it.fails`. Its temporary own-property check produced XPASS. The branch contains the regression test.

## Scope and checks

- The frozen install passed under Node 24.2.0 and pnpm 10.24.0. The lockfile checksum matched, the filtered packages/features build passed, and all six executable plugins passed their package build and typecheck. New specifications passed scoped ESLint.

- The full `corepack pnpm om:check` stopped at the root lint stage. It reported stale generated files in `apps/server/dist/platform/jini-compat` and lint violations in pre-existing app, chart plugin, and development-script files.

- The type-only port interfaces and Google Ads tool-name union are exercised by TypeScript and their callable adapter tests. They have no runtime statements to measure or mutate. Effect ports use test fixtures and deterministic responses. Production consent storage, the external vendor services, and the host’s durable replay barrier are outside the plugin units.

- Email Lifecycle and SEO have no namespace suites. OM Playbook’s namespace contains placeholders. Vitest reported no test files in those folders. At the fetched revision GBP has no review request builder.

- The named start skill and separate AI-Dev-Shop persona files were unavailable in the checkout. The GitHub fetch used approved command escalation, and the work followed the test rules in the task brief and the fetched `development/COMMON.md`.

- Source, manifests, lockfile, and migration files were verified against the base revision. Schema fingerprints therefore required no refresh.

- Checked 84 RED outcomes and 1 expected-failure XPASS outcome. The given/when matrix uses existing suites for cases they already cover, including boundary and transport branches that the new tests do not independently re-run as individual cases. Percentages show the remaining instrumentation gaps.
