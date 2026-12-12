import { BrandLogo } from '@jini-ai/ui';
import { usePluginLogo } from './plugin-logo.hooks.js';
import type { PluginLogoAsset } from './plugin-logo.rules.js';
import './plugin-logo.css';

/** Decorative mark beside a visible plugin name. */
export function PluginLogo(props: { name: string; asset?: PluginLogoAsset }) {
  const logo = usePluginLogo(props);
  return <span className="plugin-logo" aria-hidden="true" onErrorCapture={logo.onError}>
    {logo.src ? <BrandLogo key={logo.src} name={props.name} logoSrc={logo.src} faviconSize={32} className="plugin-logo-image" /> : logo.monogram}
  </span>;
}
