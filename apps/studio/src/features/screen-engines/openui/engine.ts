import { openUiInstructions } from './instructions.js';
import { OpenUiScreen } from './OpenUiScreen.js';
import type { ScreenEngine } from '../contract.js';

const version = '1';
export const openUiEngine: ScreenEngine = { id: 'openui', version, instructions: openUiInstructions({ version }), Screen: OpenUiScreen };
