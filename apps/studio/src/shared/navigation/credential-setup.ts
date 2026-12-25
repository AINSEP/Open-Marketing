/** Opt into the existing private credential control only when the link identifies this exact plugin. */
export function credentialSetupHref({ pluginId }: { pluginId: string }) {
  return '#/addons/agent-plugins?tab=installed&setup=' + encodeURIComponent(pluginId);
}
