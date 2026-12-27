import { AgentDiagnosticRow, AgentIcon, LocalCliAgentList, RemixIcon, useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { Badge, Select } from '@jini-ai/ui-kit/react';
import type { ReactNode } from 'react';
import type { AssistantSettings } from '@open-marketing/contracts';
import { PageTabs } from '../../shared/ui/PageTabs.js';
import { pickerId, type Runtime } from '../../widgets/om-chat/index.js';
import { useAgentRuntimes, type AgentRuntimeProps } from './ai-agents.hooks.js';
import { cliDiagnostic, modelStatusLabel, pluginSetupHref, readinessLabel } from './runtime.rules.js';
import './ai-agents.css';

const idleTest = { status: 'idle' } as const;
// Jini requires this callback even when the host contributes no editable environment fields.
function noEnvironmentFields() {}
/** Jini ships the CLI brand marks and keeps a letter fallback for ids it has no artwork for. */
function renderAgentIcon(agent: { id: string }) { return <AgentIcon id={agent.id} size={20} />; }

/** Three tabs: local CLIs, server models, and the installed add-ons the host passes in. */
export function AgentRuntimes(props: AgentRuntimeProps & { addons: ReactNode }) {
  const t = useT();
  const page = useAgentRuntimes(props);
  const settings = props.state.settings?.settings;
  const unknown = renderUnknownRuntimes({ runtimes: page.unknown, settings });
  const models = renderModelRuntimes({ page, sample: props.sample });
  const start = <StartChat page={page} />;
  return <section className="ai-agents" aria-busy={props.inventory.scanningAgents} aria-label={t('AI runtimes')}>
    <PageTabs page="/ai-agents" tabs={[
      { id: 'cli', label: t('CLI'), content: <div className="ai-agents-panel">
        {!props.sample && <LocalCliAgentList agents={page.cards} scan={page.scan}
          config={{ agentId: page.selectedId, modelByAgentId: page.model ? { [page.selectedId]: page.model } : {},
            reasoningByAgentId: page.reasoning ? { [page.selectedId]: page.reasoning } : {} }}
          scopeLabel={t('Runs on the agent host.')} agentHandle="ai-agents-cli"
          onSelect={page.select} onModelChange={page.changeModel} onReasoningChange={page.changeReasoning}
          cliEnvFields={[]} onEnvChange={noEnvironmentFields} agentTest={idleTest} onRescan={page.rescan} renderAgentIcon={renderAgentIcon} />}
        {unknown.length > 0 && <ul className="ai-runtime-list">{unknown}</ul>}
        {start}
      </div> },
      { id: 'models', label: props.sample ? t('Sample data') : t('Server models'), content: <div className="ai-agents-panel">
        {!props.sample && <p className="muted">{t('Runs through the server.')}</p>}
        {models.length > 0 && <ul className="ai-runtime-list">{models}</ul>}
        {start}
      </div> },
      { id: 'addons', label: t('Installed add-ons'), content: props.addons },
    ]} />
  </section>;
}

function StartChat({ page }: { page: ReturnType<typeof useAgentRuntimes> }) {
  const t = useT();
  return <div className="ai-agents-actions">
    {page.error && <LoadFailureNotice message={page.error} retryLabel={t('Try again')} retryingLabel={t('Trying again…')} onRetry={page.start} />}
    <button type="button" data-agent-element="ai-agents-start-chat" disabled={page.disabled} onClick={page.start}>{t('Start chat')}</button>
  </div>;
}

type RuntimeDetailsProps = { page: ReturnType<typeof useAgentRuntimes>; sample: boolean; settings?: AssistantSettings };

function renderUnknownRuntimes({ runtimes, settings }: { runtimes: readonly Runtime[]; settings?: AssistantSettings }) {
  const rows = [];
  for (const runtime of runtimes) rows.push(<UnknownRuntime key={runtime.id} runtime={runtime} settings={settings} />);
  return rows;
}

function renderModelRuntimes({ page, sample }: Pick<RuntimeDetailsProps, 'page' | 'sample'>) {
  const rows = [];
  for (const runtime of page.models) rows.push(<ModelRuntime key={runtime.id} runtime={runtime} page={page} sample={sample} />);
  return rows;
}

function UnknownRuntime({ runtime, settings }: { runtime: Runtime; settings?: AssistantSettings }) {
  const t = useT();
  const diagnostic = cliDiagnostic({ runtime, t });
  return <li className="ai-runtime-row">
    <strong>{runtime.name}</strong><span>{readinessLabel({ runtime, t, settings })}</span>
    {diagnostic && <AgentDiagnosticRow diagnostic={diagnostic} />}
  </li>;
}

function ModelRuntime({ runtime, page, sample }: { runtime: Runtime; page: RuntimeDetailsProps['page']; sample: boolean }) {
  const t = useT();
  const id = pickerId({ runtime });
  const selected = page.selectedModelRuntime === runtime;
  const select = page.choose.bind(null, { id });
  const options = modelOptions({ runtime, sample, t });
  const name = sample ? t(runtime.name) : runtime.name;
  const connecting = runtime.authStatus === 'missing';
  return <li className="ai-runtime-row ai-model-row">
    {runtime.available ? <button type="button" className="ai-model-name" aria-pressed={selected} onClick={select}>{name}</button> : <strong>{name}</strong>}
    <Badge className="row-status ai-model-status">{modelStatusLabel({ runtime, t })}</Badge>
    {!sample && <a className="ai-model-action" href={pluginSetupHref({ id: runtime.id })}>
      <RemixIcon name={connecting ? 'plug-line' : 'settings-3-line'} size={16} />
      <span>{connecting ? t('Connect {name}', { name: runtime.name }) : t('Manage')}</span>
    </a>}
    {selected && options.length > 0 && <Select label={t('Model')} agentHandle={false} value={page.model ?? ''} onValueChange={page.changeModelSelect} options={options} />}
  </li>;
}

function modelOptions({ runtime, sample, t }: { runtime: Runtime; sample: boolean; t: ReturnType<typeof useT> }) {
  const options = [];
  for (const model of runtime.models) options.push({ value: model.id, label: sample ? t(model.label) : model.label });
  return options;
}
