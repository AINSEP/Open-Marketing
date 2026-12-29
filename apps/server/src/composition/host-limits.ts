/** Size limits a host may change. Anything but a positive whole number keeps the default. */
export function readByteLimit({ value }: { value: string | undefined }): number | undefined {
    const bytes = Number(value);
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}
