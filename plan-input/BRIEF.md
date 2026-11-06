# Plan: Jini agent plugins that run in any host (owner-approved 11-06)

## CONTEXT BUDGET — HARD PRIORITY RULE (overrides finishing the task)
Your hard ceiling is 300k tokens of context, for you and any subagent. Stop well before it. Near 250k, start no new work: commit the plan as it stands, say what's unread, and stop. Stopping early at a committed point is always correct.

## Hard caps
1 hour wall clock. No subagents unless one read clearly saves you context; at most 2, read-only. On any cap: push what you have, report, END. Read-only on code: change nothing in Tovu or Jini. Run no test suites, builds or installs.

## The goal
Owner: "I want the plugins to be able to work anywhere. So if they're locked in Tovu, that's not going to help." Open Marketing (OM) and later hosts must run Jini's agent plugins unchanged. Today plugins load anywhere (branch cloud/plugins-anywhere) but the code that runs them lives in Tovu.

## Read
- Code: AINSEP/Tovu and AINSEP/Jini, branch cloud/plugins-anywhere. Report at cloud/reports/plugins-anywhere.md, section "What remains specific to Tovu".
- OM's audit: plan-input/audit.md in this branch. It already proposes the shape and order: Jini `./tools` subpaths like @jini-ai/search/tools, shared ports, additive only. Start from it. Check it; don't redo it. It read deployment, DNS, source control, backup, site, mail and media only at header level, and it predates the plugins-anywhere branch.
- OM's Higgsfield trim: plan-input/higgsfield-trim.md. OM's build report: ADS-memory/cloud-round-1106/higgsfield-HANDOFF.md on OM branch om/cloud-higgsfield-1106, which holds what OM already built on Jini's pieces (unreviewed).
- Tovu's older list: .cloud-coord/round2-progress.md, "Jini extraction backlog", if present. Merge it in.
- Tovu: apps/website/src/features/external-mcp (about 5,900 lines), features/agent-plugins (about 8,300 lines), features/api-connections, custom-credentials.

## Rules the plan must keep
- Find what already exists before proposing anything. Generic code goes in Jini behind ports; Tovu keeps wiring only. Vendors are never Jini packages and there's no vendor code in core; agent plugins are subpaths of @jini-ai/agent-plugins; plugins never import each other.
- Public functions take (requiredObj, optionalObj). Move "why" comments, never delete them. Complexity ceiling 10.
- Additive in Jini; Tovu switches one group at a time behind its contract tests, with the assistant getting the same tool descriptions, approvals and cards. Stale names stay readable for existing installs and saved data. Users never fix anything by hand.
- Agents overbuild. Prefer moves over rewrites. No framework. Every batch must fit one agent under 250k tokens and name its tests.
- For each hot path give frequency times size.
- Plugin digests decide bundled trust (bundled-digests.ts); plugins-anywhere changed all 34 plugin payloads. Say whether seeded activations and installs survive that, and what must be checked before it merges.

## The plan must answer
1. For each group: what moves to Jini, what stays in Tovu and why, the ports needed, and rough lines moved and added. Which of OM's 15-odd numbered needs each batch serves. Name anything the audit got wrong.
2. The 14 tovu-*.json contribution kinds: rename, alias or leave, and who loads them, with the host choosing the filename.
3. Remaining Tovu-specific bits in plugin code: Cloudflare TOVU_FORMS bindings and /_tovu routes, Google TOVU_* settings. Which change, with what compatibility for deployed sites?
4. Batches in order, with dependencies, and a rough size for each (hours, tokens). Mark which can run in parallel without conflicts. Higgsfield in OM should work unchanged as early as possible.
5. What proves it: a real plugin running in OM from Jini with no fork, and Tovu behaving the same.
6. Owner decisions needed, in plain words, each with a recommendation. Include OM's: ad-spend sidestep through custom_credential_make_request; uploaded plugins running executable tools; OM reading extensions.jini.
7. What you'd cut, and the biggest way this goes wrong.

## Output
Commit one file, plan-input/PLAN.md, to this same branch in AINSEP/Open-Marketing (a private repo), under 250 lines; mark anything unchecked UNVERIFIED and give file:line for claims. Commit nothing to Tovu or Jini, because they are public: no exploit detail there. Final message: under 150 words, with where the plan is and the top decisions. Then END.
