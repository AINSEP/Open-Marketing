/** App configuration for drawn screens, supplied by composition. Without it screens are drawn light. */
export interface ScreenAppConfig { colorScheme(): 'light' | 'dark' }
