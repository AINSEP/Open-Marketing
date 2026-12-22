/** The Office agent plugin's page. Slides is its only open piece; the assistant uses the om_deck_* tools. */
export { OfficePage } from './ui/OfficePage.js';
export { useOfficeSaveNotice } from './model/office.hooks.js';
export { createBrowserOfficeHost } from './model/browser.js';
export type { StudioOfficeHost } from './model/browser.js';
export { officeI18n } from './office-i18n.js';
export { notesI18n } from './notes-i18n.js';
