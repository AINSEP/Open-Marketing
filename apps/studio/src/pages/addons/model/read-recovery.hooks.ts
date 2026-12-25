import { useEffect, useRef } from 'react';

export interface AddonReadConnection {
  online?: boolean;
  quietReconnectVersion?: number;
}

/** Retry a failed read once after recovery. A quick reconnect has no visible offline state. */
export function useRetryRecoveredRead({ online, quietReconnectVersion, busy, failed, retry }: AddonReadConnection & {
  busy: boolean; failed: boolean; retry(): void;
}) {
  const previous = useRef({ online, quietReconnectVersion });
  useEffect(() => {
    // Keep the reconnect pending until any read or mutation in flight has settled.
    if (online && busy) return;
    const recovered = online && (previous.current.online === false || previous.current.quietReconnectVersion !== quietReconnectVersion);
    previous.current = { online, quietReconnectVersion };
    if (recovered && failed) retry();
  }, [online, quietReconnectVersion, busy, failed, retry]);
}
