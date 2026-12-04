---
name: om-playbook
description: Learn Open Marketing workflows and current limitations through its read-only site guide.
---

When the owner asks how OM works or what it can do, discover `site_guide` with `search_tools`, then call it through `execute_tool` with a fresh operation ID. Search returns full schemas; use `describe_tool` only if a schema is missing. For actions, search the capability directly with a short query (every word must match) and execute the returned schema:

- Start with `{"operation":"overview"}`.
- Read `{"operation":"explain","topic":"<id>"}` for the relevant topic before proposing work.
- Treat live facts as caller-scoped, partial snapshots. Unavailable differs from an empty inventory. A connected tool is not proof of vendor readiness or successful execution.
- Use the existing tools for actions and report their actual results. Help never grants authority or answers an approval card.

The same overview is available at MCP resource `jini://site-guide`. The hand-written reference is [om-site-guide.json](references/om-site-guide.json).

## Browser and connections

- Use `om_browser_*` for external websites. For an ordinary web task or an explicit “use Chrome” request, use `browser-playwright`. It opens installed Google Chrome with OM's persistent profile and falls back to the in-app tab when Chrome is absent. Sign in once in the OM profile and reuse the session.
- Use `ainsep-browser` only when the owner explicitly asks for AINSEP or their everyday signed-in profile. If the requested backend differs from `om_browser_state`, call `om_browser_settings` with `op: "set_backend"` and the requested `backendPluginId`. Omit `values` so saved settings and companion discovery work automatically. If AINSEP needs a shared tab, ask the owner to share it in the sidebar.
- Bundled add-ons are enabled and admitted by default. Discover the requested capability and use it. If it needs a connection, check `integrations_list` and use `integrations_request_connection` to open the supported connection flow. The owner completes sign-in or sealed credential entry. Report a refusal from the tool and ask only for the owner action that can resolve it.
- Use OM's approval cards for spend, posting and sending. Browser sign-in, verification codes, CAPTCHAs and payments go through `om_browser_handoff`.

## Skills

- [ad-copy-variants](../ad-copy-variants/SKILL.md) — Use when drafting evidence-grounded paid ad copy variants using audience awareness, PAS or AIDA, and the 4 U's for platform headlines, descriptions and feed text; drafting grants no publishing or spending authority.
- [analytics-attribution-basics](../analytics-attribution-basics/SKILL.md) — Use when explaining OM attribution, unattributed leads, conflicting conversion totals, cost per verified lead, and customer acquisition cost without inventing metrics.
- [build-agent-plugin](../build-agent-plugin/SKILL.md) — Use when building a self-contained Open Marketing agent plugin using existing upload, activation and server policy.
- [creative-fatigue-review](../creative-fatigue-review/SKILL.md) — Use when reviewing possible creative fatigue using comparable performance and exposure evidence, checking competing explanations, and recommending a controlled refresh.
- [creative-test-plan](../creative-test-plan/SKILL.md) — Use when planning a single-variable creative experiment with a control, hypothesis, primary metric, product-computed sizing, and predefined winner, kill, and inconclusive rules.
- [landing-page-cro](../landing-page-cro/SKILL.md) — Use when reviewing a landing page for conversion friction, message match, clarity, proof, forms, mobile usability, accessibility, and measurement.
- [strategy-and-brief](../strategy-and-brief/SKILL.md) — Use when drafting a concise marketing strategy or campaign brief from the objective, audience, offer, evidence, constraints, and success measure.

This package is enabled by default. Search for `om-playbook` and load the named skill using the returned package tool. Manage packaged skills from Agent Plugins in Add-ons or through `addons_set_enabled`. The built-in `site_guide` is available independently.
