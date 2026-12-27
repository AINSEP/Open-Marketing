import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const source = ({ path }: { path: string }) => readFileSync(resolve(__dirname, '../src', path), 'utf8');

/** A static import puts a page in the script every visit downloads first. */
it('imports no page, canvas or settings panel into the first download', () => {
  const shell = source({ path: 'app/shell/Shell.tsx' });
  const imports = [...shell.matchAll(/^import (?!type )\{([^}]*)\} from ['"]([^'"]+)['"];/gm)]
    .filter(([, , from]) => /pages\/|widgets\/workspace-canvas|Settings\.js|Events\.js|Picker\.js/.test(from!))
    .flatMap(([, names]) => names!.split(',').map(name => name.trim()).filter(Boolean));
  // Page frames, the save notice hook and the approval dialog's stop button are needed on every page. The
  // appearance choices are tiny and show with their heading.
  expect(imports.sort()).toEqual(['ActivitySections', 'AppearancePicker', 'BrowserStopButton', 'MeasureSections', 'SettingsSections', 'WorkspaceLanguage', 'useOfficeSaveNotice']);
});
