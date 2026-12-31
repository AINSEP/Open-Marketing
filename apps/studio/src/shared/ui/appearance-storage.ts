export type AppearanceStorage = Pick<Storage, 'getItem' | 'setItem'> | null;

export function readStored(required: { storage: AppearanceStorage; key: string }): string | null {
  try { return required.storage?.getItem(required.key) ?? null; }
  catch { /* An absent preference uses the current theme default. */ return null; }
}

export function saveStored(required: { storage: AppearanceStorage; key: string; value: string }): boolean {
  if (!required.storage) return false;
  try { required.storage.setItem(required.key, required.value); return true; }
  catch { /* The caller needs to know the preference was not persisted. */ return false; }
}
