/** App configuration for drawn screens, supplied by composition. */
export interface ScreenAppConfig { readonly mapStyleUrl: string; colorScheme(): 'light' | 'dark' }

/** OpenFreeMap needs no key. Its host receives the area of every map that is shown. */
export const defaultScreenConfig: ScreenAppConfig = {
  mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
  colorScheme: () => 'light',
};
