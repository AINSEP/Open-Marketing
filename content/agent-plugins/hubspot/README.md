# HubSpot (direct CRM plugin)

Direct HubSpot CRM v3 adapter. No hosted MCP and no vendor code in core. Authentication is one private-app access token saved through the existing `api-key` credential card (`token`).

Tools: `contacts_list`, `contacts_search`, `contact_create`, `contact_update`, `contacts_bulk_upsert`, `contact_delete`, `deals_list`, `deal_update`, `note_log`. Reads are `read`, single writes are `write`, delete is `destructive`. Bulk upsert and delete are sent to the gateway with `approval: "card"`; the server must show the exact approval card before `execute` runs.

`createHubspotAdapter({ configuration, gateway, credentials, fetch, observer, now, deadline })` is inert. Like the Resend plugin it ships no production gateway: server composition binds the gateway, credential broker and fetch. Tests run against `development/e2e/fake-services/hubspot.mjs`; no live HubSpot account was used.
