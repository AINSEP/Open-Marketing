---
name: hubspot
description: Read and update HubSpot contacts and deals, and log notes, through a private-app token. Bulk writes and deletes need the approval card.
---

Use admitted OM HubSpot tools only. Never call the HubSpot API with raw HTTP, and never put a token in chat or tool arguments.

## Connect
The plugin needs one HubSpot **private-app access token**, saved in the secure HubSpot credential form (Integrations, or `om integrations connect --plugin hubspot --token-stdin`).
You can create that token yourself on the user's behalf by using the browser (the AINSEP browser or the in-app browser) on their HubSpot account:
1. Open the user's HubSpot account (ask them to sign in if the browser is not signed in) and go to Settings, Integrations, Private Apps, Create private app.
2. Name it "Open Marketing". Under Scopes tick `crm.objects.contacts.read`, `crm.objects.contacts.write`, `crm.objects.deals.read`, `crm.objects.deals.write` and `crm.objects.notes.write` (add `crm.objects.notes.read` if offered). Choose the narrowest scopes that cover the request.
3. Create the app and show the access token only to the secure credential form: open Connect for HubSpot and have the user paste it, or let the browser fill that form. Never print, log or repeat the token.
If sign-in, two-factor or a permissions page blocks you, stop and leave one clear next action for the user.

## Tools
Every call except `accounts_discover` passes `kind` equal to the tool name; `accounts_discover` takes no arguments. Reads need only the connection (`accountId` null). Writes need the HubSpot portal bound as the account: call `accounts_discover` once, then bind the returned portal ID through the account binding tool, and pass it as `accountId`.
- `accounts_discover` reads the portal ID.
- Reads (run directly): `contacts_list`, `contacts_search`, `deals_list`. Page with the returned cursor (`after`).
- Single writes (normal write grant): `contact_create`, `contact_update`, `deal_update`, `note_log` (needs a contact id, a deal id or both).
- Bulk write `contacts_bulk_upsert` (up to 100 contacts, matched by email; it overwrites existing properties) and delete `contact_delete` (HubSpot archives the contact) always show the exact approval card. State how many records and which ones before asking. Never split a bulk write into single calls to avoid the card.

## Rules
- Property names are HubSpot internal names, lower case with underscores (`firstname`, `hs_lead_status`, `lifecyclestage`, `dealstage`). Read a record first when unsure.
- Pass lead status through `hs_lead_status`. Do not invent values; read the account's existing values.
- A contact in HubSpot is not consent. Do not email or text anyone from HubSpot data without the existing consent checks.
- An `unavailable` result on a write may have landed. Read the record back before retrying.
- Missing token, missing server binding or a 401 mean unavailable. Say so and offer to reconnect; never claim a sync happened.
