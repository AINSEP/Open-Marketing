import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { PluginLogo } from '../../src/shared/ui/PluginLogo.js';

const root = document.getElementById('root');
if (!root) throw new Error('Missing logo fixture root');
const icon = 'io.github.ainsep.openmarketing/assets/logo.png';
createRoot(root).render([
  createElement(PluginLogo, { key: 'valid', name: 'North Studio', asset: { pluginId: 'valid-logo', icon, iconDigest: 'a'.repeat(64) } }),
  createElement(PluginLogo, { key: 'broken', name: 'North Works', asset: { pluginId: 'broken-logo', icon, iconDigest: 'b'.repeat(64) } }),
  createElement(PluginLogo, { key: 'external', name: 'Alpine', asset: { pluginId: 'external-logo', icon: 'https://vendor.example/logo.png', iconDigest: 'c'.repeat(64) } }),
  createElement(PluginLogo, { key: 'default', name: 'Elan' }),
]);
