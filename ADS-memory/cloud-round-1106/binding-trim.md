# BUILD BRIEF: post to Instagram from chat (trim of binding-plan.md, checked against 09f8ee98)
Read ADS-memory/cloud-round-1105/RULES.md and development/COMMON.md §13. Rules: feature slices, index.ts only; DI through ports; fn(required, optional?); cognitive complexity <=10, nesting <=3; library-first, rule-of-two; one approval rule; no vendors in core; vendor code stays in the plugin; regression test per bug fix. No spend, no migration, no shared contract change, no live vendor call in tests.
Plan estimated 550-1,000 production lines. Binding already works, so this is about 50 production lines plus tests. A real post is a vendor call and is public: only the owner triggers it, through the card, after the build.

## Verdicts
| # | Plan item | Verdict | Why (code) |
|---|---|---|---|
| 1 | Authenticated binding tool and session adapter | ALREADY DONE | composition/account-binding.ts; index.ts:423; catalog.ts:51; sql-store.ts:34. Proven live on Meta. Gap: no test calls it (only site-guide.test.ts names it). See step 1 |
| 2 | New discovery contract in packages/contracts | CUT | The convention `vendor_<id>_accounts_discover` returning `{ accounts: [{ accountId }], hasMore }` works without one (account-binding.ts:13, :40) |
| 3 | Meta ad-account discovery | ALREADY DONE | meta-ads src/account-discovery.ts; admitted in capabilities.json:66 |
| 4 | Instagram identity for binding | KEEP, changed | om_account_bind only accepts IDs from accounts_discover, which returns ad accounts. IG IDs come from instagram_accounts, so they cannot be bound. Fix inside the plugin |
| 5 | GBP discovery | DEFER | Needs a tools export (plugin.ts:25 has capabilities only). Waits on Google approving GBP API access, a human step |
| 6 | After-connect sequence in a skill | KEEP, smaller | meta-ads SKILL.md:12 already says discover then bind. Add one line each for zero, one and several. Skip om-playbook, which ships disabled |
| 7 | Admit Instagram publish and status | KEEP | capabilities.json and plugin.json flags are false. Leave media-insights unadmitted. Not enough alone: see step 3 |
| 8 | GBP normalize and admit | DEFER | Same wait as 5. posts.ts:8 wants accounts/x/locations/y. Note GBP is text-only, so it needs no public media |
| 9 | Organic uses ordinary write approval | ALREADY DONE | instagram_publish_post has policy write (agent-plugin-backends.test.ts:371). See owner decision 2 |
| 10 | Scheduling | DEFER | Waits on one real immediate post. jobs delayed eligibility exists (jobs/src/types.ts:140) |
| 11 | X, LinkedIn, Facebook Pages | DEFER | No code yet. Next is Pages: same token, text posts need no public media. X needs a paid API tier; LinkedIn needs Community Management approval (todos.md:146) |
| 12 | Jini owner-session request | CUT | account-binding.ts:23 is a five-line inline identity; no second consumer |

## Two things the plan missed
- **Mode gate.** agent-plugin-backends.ts:1093 blocks every non-read tool except campaign deploy in both boot modes, so admission alone leaves publish showing "Local vendor account mode is read-only". agent-plugin-backends.test.ts:1095 asserts this on purpose.
- **Post not tied to the bound account.** instagram.ts:72 compares `connection.accountId` to the binding, but nothing compares `post.igUserId` (instagram.ts:115). A call bound to an ad account could post to any IG account the token reaches.

## Build, in this order
1. New apps/server/tests/account-binding.test.ts, using a fixture plugin discovery: happy path binds; ID not in discovery refused; plugin without admitted discovery refused; non-owner context refused; second call idempotent. These should pass today; they pin behaviour.
2. content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src:
   - instagram.ts near :72: for `instagram_publish_post` and `instagram_post_status`, refuse (forbidden) unless igUserId equals binding.accountId.
   - account-discovery.ts: results gain `kind: 'ad_account' | 'instagram'`; currency and timezone become optional for instagram rows only.
   - Explicit `accountId` path: try `act_<id>`; if refused, read me/accounts (reuse readAccounts, instagram.ts:142) and match igUserId. List path: append IG rows; a Pages permission failure must not lose ad accounts.
   - Move readAccounts if needed to avoid an import cycle. No new file.
3. agent-plugin-backends.ts:1093: in `paused_campaigns`, also allow `policy === 'write'`. capabilityAdmission at :1091 already runs first and fails closed unless the manifest admits that exact tool. Spend stays blocked by policy. No plugin ID or capability name in core. `read_only` is unchanged. om_message_send keeps its own gate at :142.
4. Manifests: set instagram.publish-post.v1 and instagram.post-status.v1 `admitted: true` in capabilities.json (:96 area) and plugin.json (:208, :218). Recompute instagram.* and accounts.discover fingerprints from source. Update plugin.json:5 description.
5. skills/meta-ads/SKILL.md: remove "parked" at :34 and fix :6. Sequence: instagram_accounts or accounts_discover; zero: say what access is missing; one across a complete list: bind it; several: ask. Bind the IG ID, then publish with accountId = igUserId. State the public-URL limit (below).

## Tests to add or change
- meta-ads tests/instagram.test.ts: mismatched igUserId makes no fetch; explicit IG ID discovery; ad-account list survives a me/accounts failure.
- meta-ads tests/manifests.test.ts:40: add the two IDs to the admitted list.
- apps/server/tests/agent-plugin-backends.test.ts:1095: split. `read_only` still blocks organic. `paused_campaigns` allows an admitted write but blocks an unadmitted write and a spend tool; om_message_send stays blocked in both.
- Add one case with the real meta-ads manifest: in paused mode the only newly available write is instagram_publish_post.
- Do not rewrite campaign-launch.test.ts:265; it tests a different resolver.
Cloud only.
## Overlaps
- A live local job (meta-diag worktree) works on meta-ads. Check it has merged, then rebase, since fingerprints conflict.
- No overlap with backend-trim.md or conversions-trim.md. J1 merged, so the plan's J1 warning no longer applies; index.ts and om-tools.ts are not touched.

## What a human must do
Link an Instagram Business or Creator account to the Page; grant instagram_content_publish on the token; approve each card. Agent: discover, bind, draft, publish, reconcile.

## Owner decisions
1. Allow real organic posts under the existing `OM_CAMPAIGN_WRITES=paused` flag on desktop? Recommend yes: not ad spend, exact card, flag already allows real paused writes, no new env var. Packaged apps stay read-only (apps/desktop/src/main.ts:58) unless you say otherwise.
2. Card on every post, or allow Always allow? Plugin tools aren't ownerOnly, so grants could apply (om-tools.ts:384); GBP's capability path is ownerOnly. Your 10-30 note says a card before each publish. Recommend every post; it needs ownerOnly passed through for this tool, about 2 lines at agent-plugin-backends.ts where tool contributions are built.
3. Instagram needs a public HTTPS media URL and has no text-only post (instagram-post.ts:6, :45). OM's own images are local, so from desktop the owner must supply a public URL until hosting exists. Recommend accepting this for the first post; do not build media hosting now.
4. Next platform after Instagram. Recommend Facebook Pages.

## Could not verify
- Line numbers for plugin tool ownerOnly plumbing (decision 2); check before editing.
- Live Instagram behaviour: publish code has fixtures only, and the Meta app is in development tier. me/accounts on the ads Graph version is allowed by the guard regex (instagram-fetch.ts:90) but is untested live.
- Whether reconnecting under a new connectionId conflicts with an old binding (sql-store.ts:47). There is no unbind tool; raise it if the owner hits it.

## Owner decisions, 2026-11-06
All recommendations accepted: real posts under OM_CAMPAIGN_WRITES=paused, packaged apps stay read-only, a card on every post with no Always allow, owner supplies a public image URL for now. Instagram is a priority for the owner. The meta-diag work has merged, so no rebase is needed from this branch.
