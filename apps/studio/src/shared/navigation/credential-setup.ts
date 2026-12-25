/** Open the existing private credential setup for the selected plugin. */
export function credentialSetupHref({ pluginId }: { pluginId: string }) {
  return '#/addons/agent-plugins?tab=installed&setup=' + encodeURIComponent(pluginId);
}
