---
name: pinterest-ads
description: Use OM for Pinterest account/campaign reads and grouped paused launches; reporting is unavailable; includes platform-specific campaign planning/review guidance.
---
Before the first read, find the account with `accounts_discover` and link the chosen one with `om_account_bind`.

Use OM tools list_accounts and list_campaigns after verifying the account connection. Request each nextPageToken explicitly; never automatically paginate. Use the OM Playbook connection flow for tokens. The plugin has no OAuth sign-in.
The reserved report tool returns unavailable before credentials or network I/O until vendor end-date and exact window semantics are verified. Do not claim daily metrics, translate timestamp windows, or infer missing metrics as zero from dormant codec fixtures.
Grouped paused deployment uses OM’s outbox after one owner approval for one traffic campaign, one country-targeted manual-CPC group and one existing-Pin ad. All entities stay PAUSED; readback must verify each parent before its child. Production setup is unavailable until the host supplies scoped account/Pin evidence. No standalone create, upload, activation or budget-edit tools are exposed.
On a partial/unknown outcome, retain all returned IDs and stop. Reconcile the original frozen plan with saved-ID GETs only; never resend an uncertain create or conversion. Missing IDs remain unknown.
Web signup conversions are backend measurement jobs only, requiring explicit definition/source-URL mappings and current server consent. They are not assistant tools. Ad spend requires an exact card every call. Never invent grants or call Pinterest directly from the agent.

## Marketing guidance

This guidance is advisory; use only tools listed in the OM catalog; any launch, budget or spend change goes through OM's server approval.

### Structure

- Connect each campaign's intended outcome to its ad-group audience and Pins.
  Keep product/offer themes recognisable from the Pin through the destination.
- Review the selected objective and optimization event in current Pinterest
  docs and account evidence; a platform option need not be available in OM.

### Targeting

- Use keywords for relevant searches, interests for related topics, and audience
  targeting for supplied customer, site-visitor or Pinterest-engagement groups.
- Explain each group's discovery or returning-audience purpose. Review selected
  criteria and any expansion in account evidence before describing its reach;
  a narrow keyword list alone does not prove narrow delivery.

### Creative

- For standard image ads, Pinterest recommends 2:3 at 1000 x 1500 pixels;
  PNG or JPEG is supported. Treat this size as a recommendation, not a minimum.
- Standard-image titles allow up to 100 characters and may be truncated in feeds.
  Descriptions allow up to 800 characters, support delivery relevance, and are
  not displayed in feeds; put the visible offer in the image/title.
- Keep the Pin's product, availability and offer consistent with its destination.
  Check current Pinterest docs for video or other formats; these image specs
  are not a universal creative contract.

### Budget/bidding

- Match the proposed optimization outcome to the event evidence actually
  available; a plan to drive purchases needs more than Pin engagement data.
- Assess budget viability for that audience and outcome. Check current Pinterest
  docs/account options for bidding; do not invent a universal daily minimum or
  assume an automatic mode is eligible or exposed through OM.

### Measurement pitfalls

- Distinguish saves and other Pin engagement from outbound visits and purchases.
  A popular Pin alone does not establish profitable site traffic.
- Review destination and tracking consistency when a Pin is reused across
  campaigns. State which campaign and window supplied the evidence; unavailable
  reporting remains unknown rather than proof of no sales.

For shared brief, copy, testing and attribution methods use strategy-and-brief,
ad-copy-variants, creative-test-plan and analytics-attribution-basics.

[Provenance](PROVENANCE.md)
