/** Add-ons page public API; composition owns routing and runtime injection. */
export { PluginsPage, AgentPluginsPage, SkillsPage } from './ui/PackagePages.js';
export { packageDictionaries } from './packages-i18n.js';
export { integrationDictionaries } from './integrations-i18n.js';
export { conversionGrantDictionaries } from './conversion-grants-i18n.js';
export { messagingDictionaries } from './messaging-i18n.js';

export { InstalledAgentAddons } from './ui/PackagePages.js';
export { MailProviderCard } from './ui/IntegrationsPage.js';
export { useMailProvider } from './model/integrations.hooks.js';
export { readMessageConnections, type MessageConnection } from './model/message-composer.hooks.js';
