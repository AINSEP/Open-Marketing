---
name: resend-email
description: Read Resend domains and use the server-integrated Jini mail provider for approved recipient delivery.
---

Use OM server tools. The public R2 provider is an integration module, not a new send tool; sending remains unavailable to the assistant until the server exposes the approved workflow. Never bypass it with raw HTTP/MCP.
Save one Full access API key in the secure credential form for domain reads and sending. Add the separate Svix signing secret in the optional webhookSecret field for feedback. Never put secrets in chat/tool arguments.
Domain/DNS status is an observation, not consent or send authority. Request DNS setup manually; this plugin does not write DNS or tracking configuration.
After server wiring: freeze approved content and recipients; enqueue one durable job per recipient under the ONE server policy. The required authority callback executes each send only after the server rechecks current consent, suppression/erasure, definition/grant/caps and paid-send authority under the subject lane. Normal writes use normal grants; this plugin creates no extra opt-in or approval switch.
Bulk needs a functioning HTTPS unsubscribe footer and exact List-Unsubscribe / List-Unsubscribe-Post one-click headers. Attachments are unsupported. Report provider acceptance separately from inbox delivery.
Stable delivery keys and receipts belong to the server ledger/outbox. Unknown submission outcomes require reconciliation, never blind resubmission; Jini resendPolicy must explicitly be never. Authenticate raw Svix feedback before durable dedup/suppression. START or later contact activity cannot silently restore withdrawn consent.
Missing server bindings, cost authority, Jini dependency, sender evidence or unsubscribe endpoint mean unavailable. Do not claim live delivery from fixtures.


## Draft an email or schedule a manual review

- Use `om_mail_provider_get` for the workspace's non-secret email setup state.
  Do not use the phone messaging connection tool to check email.
- Use `om_email_draft_save` to save one recipient, subject and plain-text body.
  The recipient is an address, not a contact record or a consent grant. Read the
  saved draft in Agent Plugins → Advanced → Email drafts.
- If no sender is set up, keep the draft unsent and open the secure Connect
  control. In Agent Plugins → Advanced, click the email draft setup link
  (`email-provider-setup`), which opens the installed provider's credential
  form. Never ask for a key in chat. Leave one next action to the owner.
- If the provider and sender are configured, use `om_email_schedule_review`
  with the saved revision, exact UTC milliseconds and the owner's IANA
  time zone. Review costs nothing. The provider's delivery price, sender
  verification and consent are not inferred from saved settings. A review
  never sends, even when it comes due. Cancel the review to change the draft.
- Sending a one-off email, replying from an inbox and sending a broadcast
  are separate capabilities. When the owner asks to send one email and no
  send tool is connected, it can go from their webmail in the browser with
  `om_browser_commit`, which shows the approval card.
