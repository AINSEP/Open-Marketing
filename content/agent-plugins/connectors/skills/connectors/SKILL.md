---
name: connectors
description: Find and connect MCP connectors with find_connector and connect_connector after the owner selects a catalog match.
---

# Connectors

Two tools, in this order:

1. `find_connector({ query, includeCommunity? })` — read-only search of the MCP registry.
   It returns each listing's id, title, publisher, description, transport, URL, auth
   scheme, required header NAMES (never values) and whether the publisher is verified.
2. `connect_connector({ id } | { url })` — installs exactly one connector. This is a
   write and always needs the person's approval; the approval card shows the publisher,
   whether it is Verified or Community, and the URL.

## When to use them

Use `find_connector` when the person wants to connect something that is not already
available: "connect me to X", "can you use X", "add the X server". Search with the
product or task name first, then a narrower term if the page is large.

Call `connect_connector` only after the person has seen the result and chosen one:

- Prefer a **verified remote** connector. Label community publishers as unverified when presenting the choices.
- If the result is `needs_auth`, hand the person the returned `authUrl` (or the card's
  Needs sign-in action) and wait. Do not retry in a loop.
- Never ask for an API key, token or client secret in chat. A connector that needs
  headers gets them from the host's own sign-in or settings screen.
- A local (stdio) connector is refused unless the host allows local connectors; do not
  work around that refusal.
