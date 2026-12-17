# HubSpot (direct CRM plugin)

Direct HubSpot CRM v3 adapter. No hosted MCP and no vendor code in core. Authentication is one private-app access token saved through the existing `api-key` credential card (`token`).

Tools: `contacts_list`, `contacts_search`, `contact_create`, `contact_update`, `contacts_bulk_upsert`, `contact_delete`, `deals_list`, `deal_update`, `note_log`. Reads are `read`, single writes are `write`, delete is `destructive`. Bulk upsert and delete are sent to the gateway with `approval: "card"`; the server must show the exact approval card before `execute` runs.

`createHubspotAdapter({ configuration, gateway, credentials, fetch, observer, now, deadline })` is inert. Like the Resend plugin it ships no production gateway: server composition binds the gateway, credential broker and fetch. Tests run against `development/e2e/fake-services/hubspot.mjs`; no live HubSpot account was used.

Runtime: the package entry exports `tools`, `parseTool` and `createTools`, the standard host tool ABI. The server loads it like the other vendor plugins: the host supplies the guarded fetch, the credential broker, the exact approval card (by declared effects: bulk upsert is `write`+`destructive`, delete is `destructive`) and account binding. `accounts_discover` returns the portal ID for binding. Server proof: `apps/server/tests/agent-plugin-backends.test.ts` (hubspot case).
