import { agentSubHandle } from '@jini-ai/core/agent-handles';
import { addonNavigationTargetSchema, marketplaceNavigationTargetSchema, navigationTargetSchema, plannedNavigationTargetSchema } from "@open-marketing/contracts";
import type { AddonNavigationTarget, MarketplaceNavigationTarget, NavigationTarget, PlannedNavigationTarget, StudioContribution, StudioNavigationTarget } from "@open-marketing/contracts";
const accountSetupRoute = '#/addons/agent-plugins?tab=installed&account=';
export const accountSetupLinks = {
  all: { handle: 'overview-connect-account', href: accountSetupRoute + 'all' },
  ad: { handle: 'overview-connect-ad-account', href: accountSetupRoute + 'ad' },
  social: { handle: 'overview-connect-social-account', href: accountSetupRoute + 'social' },
} as const;

/**
 * Icons: Lucide Static 1.61.0, ISC (Feather-derived icons retain MIT; notices below).
 * Sources relative to ADS-memory/.local-artifacts/codex-runs/2026-10-24-icons/sets/
 * Overview: lucide-static-1.61.0/package/icons/layout-dashboard.svg
 * Creative: lucide-static-1.61.0/package/icons/palette.svg
 * Media: lucide-static-1.61.0/package/icons/images.svg
 * Campaigns: lucide-static-1.61.0/package/icons/megaphone.svg
 * Measure: lucide-static-1.61.0/package/icons/chart-no-axes-combined.svg
 * Activity: lucide-static-1.61.0/package/icons/activity.svg
 * Plugins: lucide-static-1.61.0/package/icons/puzzle.svg
 * Agent Plugins: lucide-static-1.61.0/package/icons/blocks.svg
 * Skills: lucide-static-1.61.0/package/icons/book-open.svg
 * Integrations: lucide-static-1.61.0/package/icons/plug.svg
 * Connections: lucide-static-1.61.0/package/icons/cable.svg
 * Settings: lucide-static-1.61.0/package/icons/settings-2.svg
 * Browser: lucide-static-1.61.0/package/icons/globe.svg
 * Slides: lucide-static-1.61.0/package/icons/presentation.svg
 * Marketplace creators, sponsorships, freelancers, plugins: lucide 0.525.0 (ISC) users, radio, briefcase, store
 * Planned pages: lucide-static-1.61.0/package/icons/link-2.svg (Connect), calendar-days.svg, inbox.svg, file-chart-column.svg (Reports)
 * Automations: Lucide rocket (ISC)
 * VidCut: lucide-static-1.61.0/package/icons/scissors.svg
 * Rail toggle: lucide-static-1.61.0/package/icons/panel-left-close.svg
 * History: lucide-static-1.61.0/package/icons/arrow-left.svg, arrow-right.svg
 * Top bar settings gear: lucide-static-1.61.0/package/icons/settings.svg
 * Assistant FAB: lucide-static-1.61.0/package/icons/bot.svg
 * Group chevron: lucide-static-1.61.0/package/icons/chevron-down.svg
 * Observability: lucide-static-1.61.0/package/icons/gauge.svg
 * Forms, Brand, Messaging and Audience (bullseye with an arrow) use simple Studio-authored icons. All constants are trusted markup.
 */
/*
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
export const NAV_ICONS = {
  "playground": "<rect width=\"18\" height=\"16\" x=\"3\" y=\"4\" rx=\"2\" /><path d=\"M8 16v-3m4 3V8m4 8v-5\" />",
  "chat": "<path d=\"M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z\" />",
  "overview": "<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\" />\n  <rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\" />\n  <rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\" />\n  <rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\" />",
  "creative": "<path d=\"M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z\" />\n  <circle cx=\"13.5\" cy=\"6.5\" r=\".5\" fill=\"currentColor\" />\n  <circle cx=\"17.5\" cy=\"10.5\" r=\".5\" fill=\"currentColor\" />\n  <circle cx=\"6.5\" cy=\"12.5\" r=\".5\" fill=\"currentColor\" />\n  <circle cx=\"8.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\" />",
  "media": "<path d=\"m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16\" />\n  <path d=\"M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2\" />\n  <circle cx=\"13\" cy=\"7\" r=\"1\" fill=\"currentColor\" />\n  <rect x=\"8\" y=\"2\" width=\"14\" height=\"14\" rx=\"2\" />",
  "campaigns": "<path d=\"M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z\" />\n  <path d=\"M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14\" />\n  <path d=\"M8 6v8\" />",
  "measure": "<path d=\"M12 16v5\" />\n  <path d=\"M16 14.639V21\" />\n  <path d=\"M20 10.656V21\" />\n  <path d=\"m22 3-8.646 8.646a.5.5 0 0 1-.708 0L9.354 8.354a.5.5 0 0 0-.707 0L2 15\" />\n  <path d=\"M4 18.463V21\" />\n  <path d=\"M8 14.656V21\" />",
  "activity": "<path d=\"M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2\" />",
  "plugins": "<path d=\"M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z\" />",
  "agentPlugins": "<path d=\"M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2\" />\n  <rect x=\"14\" y=\"2\" width=\"8\" height=\"8\" rx=\"1\" />",
  "skills": "<path d=\"M12 5v16\" />\n  <path d=\"M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z\" />",
  "integrations": "<path d=\"M12 22v-5\" />\n  <path d=\"M15 8V2\" />\n  <path d=\"M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z\" />\n  <path d=\"M9 8V2\" />",
  "connections": "<path d=\"M17 19a1 1 0 0 1-1-1v-2a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2a1 1 0 0 1-1 1z\" />\n  <path d=\"M17 21v-2\" />\n  <path d=\"M19 14V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V10\" />\n  <path d=\"M21 21v-2\" />\n  <path d=\"M3 5V3\" />\n  <path d=\"M4 10a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2z\" />\n  <path d=\"M7 5V3\" />",
  "forms": "<rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"2\" /><path d=\"M8 8h8M8 12h8M8 16h4\" />",
  "brand": "<path d=\"M4 4h7l9 9-7 7-9-9z\" /><circle cx=\"8\" cy=\"8\" r=\"1\" />",
  "messaging": "<rect x=\"3\" y=\"5\" width=\"18\" height=\"14\" rx=\"2\" /><path d=\"m3 7 9 6 9-6\" />",
  "settings": "<path d=\"M14 17H5\" />\n  <path d=\"M19 7h-9\" />\n  <circle cx=\"17\" cy=\"17\" r=\"3\" />\n  <circle cx=\"7\" cy=\"7\" r=\"3\" />",
  "browser": "<circle cx=\"12\" cy=\"12\" r=\"10\" />\n  <path d=\"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20\" />\n  <path d=\"M2 12h20\" />",
  "appearance": "<path d=\"M12 2v2\" />\n  <path d=\"M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715\" />\n  <path d=\"M16 12a4 4 0 0 0-4-4\" />\n  <path d=\"m19 5-1.256 1.256\" />\n  <path d=\"M20 12h2\" />",
  "creators": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" />\n  <path d=\"M16 3.128a4 4 0 0 1 0 7.744\" />\n  <path d=\"M22 21v-2a4 4 0 0 0-3-3.87\" />\n  <circle cx=\"9\" cy=\"7\" r=\"4\" />",
  "sponsorships": "<path d=\"M16.247 7.761a6 6 0 0 1 0 8.478\" />\n  <path d=\"M19.075 4.933a10 10 0 0 1 0 14.134\" />\n  <path d=\"M4.925 19.067a10 10 0 0 1 0-14.134\" />\n  <path d=\"M7.753 16.239a6 6 0 0 1 0-8.478\" />\n  <circle cx=\"12\" cy=\"12\" r=\"2\" />",
  "freelancers": "<path d=\"M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16\" />\n  <rect width=\"20\" height=\"14\" x=\"2\" y=\"6\" rx=\"2\" />",
  "store": "<path d=\"m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7\" />\n  <path d=\"M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8\" />\n  <path d=\"M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4\" />\n  <path d=\"M2 7h20\" />\n  <path d=\"M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7\" />",
  "connect": "<path d=\"M9 17H7A5 5 0 0 1 7 7h2\" />\n  <path d=\"M15 7h2a5 5 0 1 1 0 10h-2\" />\n  <line x1=\"8\" x2=\"16\" y1=\"12\" y2=\"12\" />",
  "pdf": "<path d=\"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 16h8\"/>",
  "spreadsheet": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><path d=\"M3 9h18m-18 6h18M9 3v18m6-18v18\"/>",
  "notes": "<path d=\"M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z\"/><path d=\"M15 3v4a2 2 0 0 0 2 2h4M7 13h10M7 17h6\"/>",
  "docs": "<path d=\"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z\"/><path d=\"M14 2v6h6M8 13h8M8 17h8\"/>",
  "slides": "<path d=\"M2 3h20\" />\n  <path d=\"M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3\" />\n  <path d=\"m7 21 5-5 5 5\" />",
  "vidCut": "<circle cx=\"6\" cy=\"6\" r=\"3\" />\n  <path d=\"M8.12 8.12 12 12\" />\n  <path d=\"M20 4 8.12 15.88\" />\n  <circle cx=\"6\" cy=\"18\" r=\"3\" />\n  <path d=\"M14.8 14.8 20 20\" />",
  "calendar": "<path d=\"M8 2v4\" />\n  <path d=\"M16 2v4\" />\n  <rect width=\"18\" height=\"18\" x=\"3\" y=\"4\" rx=\"2\" />\n  <path d=\"M3 10h18\" />\n  <path d=\"M8 14h.01\" />\n  <path d=\"M12 14h.01\" />\n  <path d=\"M16 14h.01\" />\n  <path d=\"M8 18h.01\" />\n  <path d=\"M12 18h.01\" />\n  <path d=\"M16 18h.01\" />",
  "audience": "<path d=\"M13 4.23A9 9 0 1 0 19.77 11\" />\n  <path d=\"M12 8.61A4.5 4.5 0 1 0 15.39 12\" />\n  <path d=\"m11 13 5.5-5.5\" />\n  <path d=\"M16.5 7.5v-3l3-3v3h3l-3 3z\" />",
  "inbox": "<polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\" />\n  <path d=\"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z\" />",
  "automations": "<path d=\"M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z\" />\n  <path d=\"m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z\" />\n  <path d=\"M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0\" />\n  <path d=\"M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5\" />",
  "reports": "<path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\" />\n  <path d=\"M14 2v5a1 1 0 0 0 1 1h5\" />\n  <path d=\"M8 18v-2\" />\n  <path d=\"M12 18v-4\" />\n  <path d=\"M16 18v-6\" />",
  "observability": "<path d=\"m12 14 4-4\" />\n  <path d=\"M3.34 19a10 10 0 1 1 17.32 0\" />",
  "rail": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" />\n  <path d=\"M9 3v18\" />\n  <path d=\"m16 15-3-3 3-3\" />",
  "gear": "<path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915\" />\n  <circle cx=\"12\" cy=\"12\" r=\"3\" />",
  "back": "<path d=\"m12 19-7-7 7-7\" />\n  <path d=\"M19 12H5\" />",
  "forward": "<path d=\"M5 12h14\" />\n  <path d=\"m12 5 7 7-7 7\" />",
  "assistant": "<path d=\"M12 8V4H8\" />\n  <rect width=\"16\" height=\"12\" x=\"4\" y=\"8\" rx=\"2\" />\n  <path d=\"M2 14h2\" />\n  <path d=\"M20 14h2\" />\n  <path d=\"M15 13v2\" />\n  <path d=\"M9 13v2\" />",
  "chevron": "<path d=\"m6 9 6 6 6-6\" />"
} as const;

/** Explicit routes; agent text and arbitrary URLs never become navigation. */
export const ROUTES: Readonly<Record<StudioNavigationTarget, { label: string; description: string; icon: string }>> = {
  workspaces: { label: "Dashboard", description: "Start something new or pick up where you left off.", icon: NAV_ICONS.overview },
  "/chat": { label: "Chat", description: "Talk with your assistant.", icon: NAV_ICONS.chat },
  "/ai-agents": { label: "AI Agents", description: "Choose which AI does the work and see your installed add-ons.", icon: NAV_ICONS.assistant },
  playground: { label: "Playground", description: "Explore your marketing data with charts and tables.", icon: NAV_ICONS.playground },
  creative: { label: "Creative", description: "Turn a brief into creative worth testing.", icon: NAV_ICONS.creative },
  "media-library": { label: "Media", description: "Your pictures, videos and files.", icon: NAV_ICONS.media },
  campaigns: { label: "Campaigns", description: "Draft first. Review every spend call before it runs.", icon: NAV_ICONS.campaigns },
  measure: { label: "Measure", description: "Understand results with clearly attributed evidence.", icon: NAV_ICONS.measure },
  connections: { label: "Connectors", description: "Find apps to connect and manage the ones you use.", icon: NAV_ICONS.connections },
  plugins: { label: "Plugins", description: "Replaceable capabilities with one approval policy.", icon: NAV_ICONS.plugins },
  activity: { label: "Activity", description: "Follow jobs, approvals, and outcomes.", icon: NAV_ICONS.activity },
  settings: { label: "Settings", description: "Workspace controls and generation allowance.", icon: NAV_ICONS.settings },
  "/settings/forms": { label: "Forms", description: "Choose what your lead forms ask visitors.", icon: NAV_ICONS.forms },
  "/settings/brand": { label: "Brand", description: "Set your business name, logo, colours and how you want to sound.", icon: NAV_ICONS.brand },
  "/settings/messaging": { label: "Messaging", description: "See who sends your messages and how people can opt out.", icon: NAV_ICONS.messaging },
  appearance: { label: "Appearance", description: "Theme, light or dark, and accent for this device.", icon: NAV_ICONS.appearance },
  observability: { label: "Observability", description: "See how long pages and requests take on this computer, and whether recording is on.", icon: NAV_ICONS.observability },
  browser: { label: "Browser", description: "Control what the assistant does in a web browser, or stop it.", icon: NAV_ICONS.browser },
  "/addons/plugins": { label: "Plugins", description: "Upload and manage your workspace plugins.", icon: NAV_ICONS.plugins },
  "/addons/agent-plugins": { label: "Agent Plugins", description: "Manage assistant capabilities and their skills.", icon: NAV_ICONS.agentPlugins },
  "/addons/skills": { label: "Skills", description: "Upload and manage instructions for the assistant.", icon: NAV_ICONS.skills },
  "/addons/integrations": { label: "Integrations", description: "Save access tokens and manage connected accounts.", icon: NAV_ICONS.integrations },
  "/marketplace/creators": { label: "Creators", description: "UGC creators, influencers, affiliates and on-camera talent.", icon: NAV_ICONS.creators },
  "/marketplace/sponsorships": { label: "Sponsorships", description: "Newsletter, podcast and stream sponsorships.", icon: NAV_ICONS.sponsorships },
  "/marketplace/freelancers": { label: "Freelancers", description: "Editors, designers, writers and voice-over artists.", icon: NAV_ICONS.freelancers },
  "/marketplace/plugins": { label: "Plugins", description: "Plugins and agent plugins, free to download.", icon: NAV_ICONS.store },
  "/connect": { label: "Connectors", description: "Find apps to connect and manage the ones you use.", icon: NAV_ICONS.connect },
  "/vidcut": { label: "VidCut", description: "Turn raw video into a clean cut, without the pauses and mistakes.", icon: NAV_ICONS.vidCut },
  "/calendar": { label: "Calendar", description: "See which posts and launches go out when, across channels.", icon: NAV_ICONS.calendar },
  "/audience": { label: "Audience", description: "Your contacts, leads and customers.", icon: NAV_ICONS.audience },
  "/inbox": { label: "Inbox", description: "Comments, messages and replies in one place.", icon: NAV_ICONS.inbox },
  "/automations": { label: "Automations", description: "Saved routines, like a report of last week\u2019s numbers sent to you every Monday.", icon: NAV_ICONS.automations },
  "/docs": { label: "Docs", description: "Write and edit documents.", icon: NAV_ICONS.docs },
  "/spreadsheets": { label: "Spreadsheets", description: "Edit and analyze spreadsheets.", icon: NAV_ICONS.spreadsheet },
  "/pdf": { label: "PDF", description: "Read and arrange Library PDFs.", icon: NAV_ICONS.pdf },
  "/notes": { label: "Notes", description: "Write and keep notes.", icon: NAV_ICONS.notes },
  "/slides": { label: "Slides", description: "Make slide decks here or ask the assistant to build one.", icon: NAV_ICONS.slides },
  "/reports": { label: "Reports", description: "Shareable summaries built from Measure.", icon: NAV_ICONS.reports },
};
/** Narrow shared route names without admitting arbitrary paths. */
export function isAddonTarget(required: { target: StudioNavigationTarget }): required is { target: AddonNavigationTarget } {
  return addonNavigationTargetSchema.safeParse(required.target).success;
}

export function isMarketplaceTarget(required: { target: StudioNavigationTarget }): required is { target: MarketplaceNavigationTarget } {
  return marketplaceNavigationTargetSchema.safeParse(required.target).success;
}

export function isPlannedTarget(required: { target: StudioNavigationTarget }): required is { target: PlannedNavigationTarget } {
  return plannedNavigationTargetSchema.safeParse(required.target).success;
}

/** Pages the snapshot canvas draws; add-on, appearance and browser pages draw themselves. */
export function isCanvasTarget(required: { target: StudioNavigationTarget }): required is { target: NavigationTarget } {
  return navigationTargetSchema.safeParse(required.target).success;
}

/** Sidebar links above every group, in display order: Dashboard first. */
export const NAV_TOP = ["workspaces", "/ai-agents", "/chat", "playground"] as const;

/** Literal sidebar destinations in display order. */
export const NAV_GROUPS: readonly { label: string; targets: readonly StudioNavigationTarget[] }[] = [
  { label: "CREATE", targets: ["creative", "media-library", "/vidcut", "campaigns", "/calendar", "/settings/brand"] },
  { label: "AUDIENCE", targets: ["/audience", "/inbox", "/settings/forms", "/settings/messaging"] },
  { label: "OFFICE", targets: ["/docs", "/slides", "/spreadsheets", "/pdf", "/notes"] },
  { label: "INSIGHTS", targets: ["measure", "/reports", "activity"] },
  { label: "AUTOMATE", targets: ["/automations", "browser"] },
  { label: "MARKETPLACE", targets: ["/marketplace/creators", "/marketplace/sponsorships", "/marketplace/freelancers", "/marketplace/plugins"] },
  { label: "ADD-ONS", targets: [] },
  { label: "SYSTEM", targets: ["settings", "appearance", "observability"] },
];

/** Bind server-contributed add-on links without changing the permitted routes. */
export function navigationGroups({ contributions }: { contributions: readonly StudioContribution[] }): typeof NAV_GROUPS {
  const addOns = contributions.flatMap(entry => entry.kind === 'admin' ? [entry.id] : []);
  return NAV_GROUPS.map(group => group.label === 'ADD-ONS' ? { ...group, targets: [...addOns, "/connect"] } : group);
}

export const WORKSPACE_CANVAS_HANDLE = 'workspace-canvas';
export const SIDEBAR_RAIL_HANDLE = 'sidebar-rail-toggle';
export const HISTORY_BACK_HANDLE = 'history-back';
export const HISTORY_FORWARD_HANDLE = 'history-forward';
export function navGroupToggleHandle({ id }: { id: string }): string { return agentSubHandle({ base: id, action: 'toggle' }); }
export const navGroupToggleHandles = NAV_GROUPS.map(({ label }) => navGroupToggleHandle({ id: 'nav-' + label.toLowerCase() }));

/** Pages that are not open yet or not finished: grayed in the sidebar with a Soon tag, still clickable.
 * The owner decides when a page leaves this list (12-20: unfinished pages must not look done). */
export const SOON_TARGETS: ReadonlySet<StudioNavigationTarget> = new Set(["/marketplace/creators", "/marketplace/sponsorships", "/marketplace/freelancers", "/marketplace/plugins", ...plannedNavigationTargetSchema.options.filter(target => target !== "/connect"),
  "creative", "measure", "activity", "browser"]);

