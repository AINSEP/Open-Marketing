import type { AppError } from "@open-marketing/contracts";

const systemCodes = ["EACCES", "EPERM", "ENOENT", "EIO", "ENOSPC", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT"] as const;

/** A safe system code for a shell log, never the error's own text. The packaged shell ships no
 * workspace package, so it cannot call the contracts helper at run time.
 * @example shellFailureCause({ error });
 */
export function shellFailureCause({ error }: { error: unknown }): NonNullable<AppError["cause"]> {
 const code = (error as { code?: unknown } | null | undefined)?.code;
 return systemCodes.find(known => known === code) ?? "Error";
}
