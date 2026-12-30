import { createContext } from 'react';
import type { ScreenHost } from '../contract.js';

/** The library's components read the app's choices from here. Without it they load nothing. */
export const OpenUiHostContext = createContext<ScreenHost | null>(null);
