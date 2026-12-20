export type AppearanceStorage = Pick<Storage, 'getItem' | 'setItem'> | null;

export function readStored(required: { storage: AppearanceStorage; key: string }): string | null {
  try { return required.storage?.getItem(required.key) ?? null; }
  catch { return null; }
}

export function saveStored(required: { storage: AppearanceStorage; key: string; value: string }): boolean {
  if (!required.storage) return false;
  try { required.storage.setItem(required.key, required.value); return true; }
  catch { return false; }
}
