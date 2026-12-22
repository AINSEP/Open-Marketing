/** The error's name and code only: a message can repeat an environment value or a request header. */
export function bootFailureLine({ label, error }: { label: string; error: unknown }): string {
    const { name, code, cause } = (error ?? {}) as { name?: unknown; code?: unknown; cause?: { code?: unknown } };
    const detail = [name, code ?? cause?.code].filter((part): part is string => typeof part === 'string' && /^[\w-]{1,64}$/.test(part));
    return detail.length ? `${label} (${detail.join(' ')})\n` : `${label}\n`;
}
