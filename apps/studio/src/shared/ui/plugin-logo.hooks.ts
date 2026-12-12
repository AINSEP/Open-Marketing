import { useState } from 'react';
import { pluginLogoSource, pluginMonogram } from './plugin-logo.rules.js';
import type { PluginLogoAsset } from './plugin-logo.rules.js';

export function usePluginLogo({ name, asset }: { name: string; asset?: PluginLogoAsset }) {
  const src = asset ? pluginLogoSource(asset) : null;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const onError = (): void => { setFailedSrc(src); };
  return { src: src === failedSrc ? null : src, monogram: pluginMonogram({ name }), onError };
}
