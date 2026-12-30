export function pausedAds(required: { creativeDigest: string }): {
  authorize(): void;
  read(required: { path: string; fields?: string | null }): unknown;
  write(required: { path: string; body?: string; image?: Uint8Array }): { code: number; value?: unknown };
};
