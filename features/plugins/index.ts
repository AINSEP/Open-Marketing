export { createPluginService } from './src/service.js';
export { createReadCache } from './src/description-cache.js';
export { pluginsAdminContributions } from './src/studio-contributions.js';
export { addonBoundary, addonFailure } from './src/results.js';
export type { PluginService, AddonDependencies, AddonRepository, AddonPackageAdapter, PreparedAddon, AddonDescription, AddonDiscovery } from './src/types.js';
export type { PluginAuditPort } from './src/ports.js';
export { createMemoryPluginRepo, createMemoryPluginAudit, createMemoryPluginObserver } from './src/memory.js';
