/** App configuration for drawn screens, supplied by composition. */
export interface ScreenAppConfig { colorScheme(): 'light' | 'dark' }

export const defaultScreenConfig: ScreenAppConfig = {
  colorScheme: () => 'light',
};
