import { z } from 'zod';
import { applyAdminTheme, defaultAdminTheme, type AdminTheme } from '@jini-ai/ui/theme';
import { themePackActionSchema, themePackIdSchema, themePackJsonLimit, type Outcome } from '@open-marketing/contracts';
import { readStored, saveStored, type AppearanceStorage } from '../shared/ui/appearance-storage.js';

const packKey = 'om.admin-theme-packs.v1';
const maxPacks = 8;
const metadataText = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u);
const packSchema = z.strictObject({
  id: themePackIdSchema, name: metadataText, version: metadataText, author: metadataText,
  schemes: z.strictObject({ light: z.unknown(), dark: z.unknown() }),
  fonts: z.strictObject({ body: z.unknown(), heading: z.unknown(), mono: z.unknown().optional() }).optional(),
  radius: z.unknown().optional(), density: z.unknown().optional(), css: z.string().max(4096).optional(),
});
const savedSchema = z.strictObject({
  active: themePackIdSchema.nullable(), installed: z.array(z.string().max(themePackJsonLimit)).max(maxPacks),
});
const tokenDeclaration = /^(--[a-z][a-z0-9-]*)\s*:\s*([-\w#.,% +/]+)$/;
type Declaration = readonly [string, string];
export interface ThemePack {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly author: string;
  readonly theme: AdminTheme;
  readonly declarations: readonly Declaration[];
  readonly json: string;
}
type Snapshot = { active: ThemePack | null; installed: readonly ThemePack[] };
type Receipt = { status: 'installed' | 'removed'; id: string };

function failure(required: { message: string; code?: 'invalid_input' | 'unavailable' | 'conflict' | 'limit_exceeded' }): Outcome<never> {
  return { ok: false, error: { code: required.code ?? 'invalid_input', message: required.message, retryable: false } };
}

function parseJson(required: { text: string }): unknown {
  try { return JSON.parse(required.text); }
  catch { /* Invalid theme JSON supplies no usable pack. */ return null; }
}

function cssDeclarations(required: { css: string }): Outcome<readonly Declaration[]> {
  const declarations: Declaration[] = [];
  const seen = new Set<string>();
  for (const text of required.css.split(';')) {
    const rule = text.trim();
    if (!rule) continue;
    const match = tokenDeclaration.exec(rule);
    if (!match) return failure({ message: 'Pack CSS must contain only custom property declarations with literal values, such as --jini-radius-sm: 9px.' });
    const key = match[1]!;
    const value = match[2]!;
    if (seen.has(key)) return failure({ message: 'Declare each CSS custom property only once.' });
    seen.add(key);
    declarations.push([key, value]);
  }
  return { ok: true, value: declarations };
}

/** The public applier calls its own validator before it touches a detached element.
 * The pack envelope admits font stacks, so validation cannot load a stylesheet.
 */
function checkedTheme(required: { candidate: unknown; document: Document }): Outcome<AdminTheme> {
  const theme = required.candidate as AdminTheme;
  try {
    applyAdminTheme({ theme }, { target: required.document.createElement('div'), document: required.document })();
    return { ok: true, value: theme };
  } catch {
    return failure({ message: 'Provide complete light and dark palettes with valid colors, and valid font, radius and density values.' });
  }
}

function readPack(required: { json: string; document: Document }): Outcome<ThemePack> {
  const parsed = packSchema.safeParse(parseJson({ text: required.json }));
  if (!parsed.success) return failure({ message: 'Use JSON with an id, name, version, author and light and dark schemes. Fonts can include local font stacks.' });
  const { id, name, version, author, schemes, fonts, radius, density, css } = parsed.data;
  const declarations = cssDeclarations({ css: css ?? '' });
  if (!declarations.ok) return declarations;
  const theme = checkedTheme({ candidate: { name: 'pack-' + id, ...schemes, fonts: fonts ?? defaultAdminTheme.fonts, radius, density }, document: required.document });
  if (!theme.ok) return theme;
  return { ok: true, value: { id, name, version, author, theme: theme.value, declarations: declarations.value, json: required.json } };
}

function restored(required: { storage: AppearanceStorage; document?: Document }): Snapshot {
  const { document } = required;
  const text = readStored({ storage: required.storage, key: packKey });
  if (!document || !text || text.length > maxPacks * themePackJsonLimit * 2 + 1024) return { active: null, installed: [] };
  const saved = savedSchema.safeParse(parseJson({ text }));
  if (!saved.success) return { active: null, installed: [] };
  const installed = new Map<string, ThemePack>();
  for (const json of saved.data.installed) {
    const pack = readPack({ json, document });
    if (pack.ok) installed.set(pack.value.id, pack.value);
  }
  return { active: installed.get(saved.data.active ?? '') ?? null, installed: [...installed.values()] };
}

function applyDeclarations(required: { style: CSSStyleDeclaration; declarations: readonly Declaration[] }): () => void {
  const { style } = required;
  const original = required.declarations.map(([key, value]) => {
    const previous = { key, value: style.getPropertyValue(key), priority: style.getPropertyPriority(key) };
    style.setProperty(key, value);
    return previous;
  });
  return () => {
    for (const { key, value, priority } of original) {
      if (value) style.setProperty(key, value, priority);
      else style.removeProperty(key);
    }
  };
}

export type ThemePackStore = ReturnType<typeof createThemePacks>;

/** One device-local ledger, shared by Appearance and the authenticated chat binding. */
export function createThemePacks(required: { root: HTMLElement | null; storage: AppearanceStorage }) {
  const { root, storage } = required;
  const document = root?.ownerDocument;
  const listeners = new Set<() => void>();
  let snapshot = restored({ storage, document });
  let release: (() => void) | undefined;

  function persist(next: Snapshot): boolean {
    const value = JSON.stringify({ active: next.active?.id ?? null, installed: next.installed.map(pack => pack.json) });
    if (!saveStored({ storage, key: packKey, value })) return false;
    snapshot = next;
    for (const listener of listeners) listener();
    return true;
  }

  function install({ json }: { json: string }): Outcome<Receipt> {
    if (!document) return failure({ code: 'unavailable', message: 'Open Studio to install a theme pack.' });
    const pack = readPack({ json, document });
    if (!pack.ok) return pack;
    const existing = snapshot.installed.find(item => item.id === pack.value.id);
    if (existing?.json === json) return { ok: true, value: { status: 'installed', id: existing.id } };
    if (existing) return failure({ code: 'conflict', message: 'A pack with this ID is installed. Remove it before installing a replacement.' });
    if (snapshot.installed.length >= maxPacks) return failure({ code: 'limit_exceeded', message: 'Remove a theme pack before installing another. This device can store up to eight.' });
    return persist({ ...snapshot, installed: [...snapshot.installed, pack.value] })
      ? { ok: true, value: { status: 'installed', id: pack.value.id } } : storageFailure();
  }

  function remove({ id }: { id: string }): Outcome<Receipt> {
    const installed = snapshot.installed.filter(pack => pack.id !== id);
    if (installed.length === snapshot.installed.length) return { ok: true, value: { status: 'removed', id } };
    const active = snapshot.active?.id === id ? null : snapshot.active;
    return persist({ active, installed }) ? { ok: true, value: { status: 'removed', id } } : storageFailure();
  }

  function clearPaint(): void {
    release?.();
    release = undefined;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe({ listener }: { listener: () => void }) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispatch({ input }: { input: unknown }): Outcome<Receipt> {
      const parsed = themePackActionSchema.safeParse(input);
      if (!parsed.success) return failure({ message: 'Provide a theme pack JSON file of up to 16 KiB or a valid pack ID to remove.' });
      return parsed.data.action === 'install' ? install(parsed.data) : remove(parsed.data);
    },
    select({ id }: { id: string | null }): Outcome<void> {
      const active = snapshot.installed.find(pack => pack.id === id) ?? null;
      if (id !== null && active === null) return failure({ message: 'This theme pack is no longer installed.' });
      return snapshot.active === active || persist({ ...snapshot, active }) ? { ok: true, value: undefined } : storageFailure();
    },
    paint({ pack }: { pack: ThemePack }) {
      if (!root || !document) return;
      const releaseTheme = applyAdminTheme({ theme: pack.theme }, { target: root, document });
      const releaseCss = applyDeclarations({ style: root.style, declarations: pack.declarations });
      release = () => { releaseCss(); releaseTheme(); };
    },
    clearPaint,
  };
}

function storageFailure(): Outcome<never> {
  return failure({ code: 'unavailable', message: 'Studio could not save the theme pack on this device.' });
}
