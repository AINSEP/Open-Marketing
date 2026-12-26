import { useEffect, useState } from 'react';
import type { LocalAccess } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useProjectionRevision } from '../../shared/api/projections.js';

export function useLocalAccessSettings({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }) {
  const access = api.localAccess;
  const revision = useProjectionRevision({ revisions: api.projections, projection: 'local-access' });
  const [mode, setMode] = useState<LocalAccess>();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(!access);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = access ? () => { setReading(true); setAttempt(value => value + 1); } : undefined;

  useEffect(() => {
    if (!access || busy) return;
    const controller = runtime.abort();
    void access.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setReading(false);
      setUnavailable(!result.ok);
      if (!result.ok) return;
      setMode(result.value.localAccess);
      if (result.value.localAccess === 'open') setToken('');
    }, () => { if (!controller.signal.aborted) { setReading(false); setUnavailable(true); } });
    return () => controller.abort();
  }, [access, busy, revision, runtime, attempt]);

  async function lock() {
    if (!access || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await access.lock({});
      if (!result.ok) { setFailed(true); return; }
      setMode(result.value.localAccess);
      setToken(result.value.mcpToken);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  async function open() {
    if (!access || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await access.requestOpen({});
      if (!result.ok) { setFailed(result.error.code !== 'cancelled'); return; }
      setMode(result.value.localAccess);
      setToken('');
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return { mode, token, busy, reading, unavailable: !access || unavailable, failed, lock, open, retry };
}
