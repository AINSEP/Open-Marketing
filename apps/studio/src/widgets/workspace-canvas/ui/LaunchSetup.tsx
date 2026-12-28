import { useT } from '@jini-ai/ui';
import { Button, TextField } from '@jini-ai/ui-kit/react';
import type { LaunchSetupProps, SetupCheck } from './launch-setup.hooks.js';
import { setupTargetKey, useLaunchSetup, useSetupPanel } from './launch-setup.hooks.js';

export function LaunchSetup(props: LaunchSetupProps) {
  const t = useT();
  const panel = useSetupPanel({});
  if (!props.api.tool) return null;
  return <section aria-label={t('Launch setup')}>
    <Button variant="secondary" onPress={panel.toggle}>{t('Launch setup')}</Button>
    {panel.open && <SetupChecklist {...props} />}
  </section>;
}

function SetupChecklist(props: LaunchSetupProps) {
  const t = useT();
  const setup = useLaunchSetup(props);
  return <div className="launch-setup">
    {setup.hasMore && <Button variant="secondary" onPress={setup.more} disabled={setup.waiting}>{t('Load more')}</Button>}
    {setup.targets.length > 0 && <form onSubmit={setup.submit}>
      <label>{t('Ad account')} <select value={setup.selection} onChange={setup.select} disabled={setup.waiting}>
        {setup.targets.map(renderTarget)}
      </select></label>
      <TextField label={t('Page ID (optional)')} value={setup.pageId} onValueChange={setup.editPage} disabled={setup.waiting} />
      <Button type="submit" pending={setup.waiting}>{t('Check launch setup')}</Button>
    </form>}
    {setup.status && <p role="status">{t(setup.status)}</p>}
    {setup.ready !== undefined && <p role="status">{t(setup.ready ? 'Ready to launch' : 'Not ready to launch')}</p>}
    {setup.steps.map(renderStep)}
  </div>;
}

function renderTarget(target: ReturnType<typeof useLaunchSetup>['targets'][number]) {
  const key = setupTargetKey(target);
  return <option key={key} value={key}>
    {target.label} · {target.accountId}
  </option>;
}

function renderStep(step: SetupCheck) {
  return <SetupCard key={step.id} step={step} />;
}

function SetupCard({ step }: { step: SetupCheck }) {
  const t = useT();
  return <article>
    <h3>{step.fix || step.id}</h3>
    <p>{t(step.status === 'blocked' ? 'Blocked' : 'Needs verification')}</p>
  </article>;
}
