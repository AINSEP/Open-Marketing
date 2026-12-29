import { RemixIcon, useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui-kit/react';
import type { useAppearance } from "../../shared/ui/index.js";
import { ACCENTS } from "../../themes/registry.js";

type Appearance = ReturnType<typeof useAppearance>;

/** One device-local picker; native radios provide focus, arrow keys and checked semantics. */
export function AppearancePicker(props: { appearance: Appearance }) {
  const t = useT();
  return <section className="settings-card appearance-card" data-shell-surface="card" aria-label={t('Appearance')}>
    <span className="eyebrow">{t('DEVICE PREFERENCES')}</span>
    <div className="appearance-control">
      <Select className="jini-input" label={t('Appearance')} agentHandle="appearance-mode" attrs={{ id: 'appearance-mode' }}
        value={props.appearance.preference} onValueChange={props.appearance.change}
        options={[{ value: 'system', label: t('System') }, { value: 'light', label: t('Light') }, { value: 'dark', label: t('Dark') }]} />
      <span className="muted">{t('System follows your device’s light or dark appearance.')}</span>
    </div>
    <fieldset className="appearance-theme-grid">
      <legend>{t('Theme')}</legend>
      {renderThemeChoices(props)}
    </fieldset>
    {!props.appearance.activePack && <fieldset className="appearance-accents">
      <legend>{t('Accent')}</legend>
      <AccentChoice appearance={props.appearance} choice={ACCENTS.default} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.green} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.blue} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.violet} />
    </fieldset>}
    <div className="appearance-control appearance-pack">
      <input id="appearance-pack-file" className="visually-hidden" type="file" accept=".json,application/json" aria-describedby="appearance-pack-format" onChange={props.appearance.uploadPack} />
      <label htmlFor="appearance-pack-file" className="jini-btn jini-btn-secondary"><RemixIcon name="upload-2-line" size={16} />{t('Install theme pack')}</label>
      <span className="muted" id="appearance-pack-format">JSON (.json)</span>
    </div>
    {props.appearance.packError && <p role="alert">{t(props.appearance.packError)}</p>}
  </section>;
}

function renderThemeChoices({ appearance }: { appearance: Appearance }) {
  const choices = [];
  for (const theme of appearance.themes) choices.push(<ThemeChoice key={theme.id} appearance={appearance} theme={theme} />);
  for (const pack of appearance.installedPacks) choices.push(<PackChoice key={pack.id} appearance={appearance} pack={pack} />);
  return choices;
}

function PackChoice(props: { appearance: Appearance; pack: Appearance["installedPacks"][number] }) {
  const t = useT();
  return <div className="appearance-control">
    <label><input type="radio" name="admin-theme" value={'pack-' + props.pack.id}
      data-agent-element={'appearance-pack-' + props.pack.id} data-agent-role="field" data-agent-label={props.pack.name}
      checked={props.appearance.activePack?.id === props.pack.id} onChange={props.appearance.selectPack.bind(null, { id: props.pack.id })} /> {props.pack.name}</label>
    <span className="muted">{props.pack.author} · {props.pack.version}</span>
    <button type="button" onClick={props.appearance.removePack.bind(null, { id: props.pack.id })}>{t('Remove {name}', { name: props.pack.name })}</button>
  </div>;
}

/** Preview colours are registry samples, never style values from storage or user input. */
function ThemeChoice(props: { appearance: Appearance; theme: Appearance["themes"][number] }) {
  const t = useT();
  const label = props.theme.label === 'OM Ink' ? props.theme.label : t(props.theme.label);
  return <label className="appearance-theme-choice">
    <span aria-hidden="true" data-theme-preview={props.theme.id} data-scheme={props.appearance.scheme} style={{ display: "block", width: "100%", height: 64, padding: 8, borderRadius: "var(--jini-radius-sm)", background: props.theme.preview[props.appearance.scheme].bg }}>
      <span style={{ display: "block", height: "100%", padding: 8, borderRadius: "var(--jini-radius-sm)", background: props.theme.preview[props.appearance.scheme].panel, color: props.theme.preview[props.appearance.scheme].text }}>
        <span style={{ display: "block", width: "65%", height: 3, background: "currentColor", marginBottom: 8 }} />
        <span style={{ display: "block", width: 18, height: 18, borderRadius: "var(--jini-radius-pill)", background: ACCENTS[props.appearance.accents[props.theme.id] ?? "default"].swatch[props.appearance.scheme] ?? props.theme.preview[props.appearance.scheme].accent }} />
      </span>
    </span>
    <span><input type="radio" name="admin-theme" value={props.theme.id} checked={!props.appearance.activePack && props.appearance.theme === props.theme.id} onChange={props.appearance.changeTheme}
      data-agent-element={"appearance-theme-" + props.theme.id} data-agent-role="field" data-agent-label={t('{name} theme', { name: label })} /> {label}</span>
  </label>;
}

/** Dots accompany visible names and native checked indicators; colour is never the only cue. */
function AccentChoice(props: { appearance: Appearance; choice: (typeof ACCENTS)[keyof typeof ACCENTS] }) {
  const t = useT();
  const label = t(props.choice.label);
  return <label className="appearance-accent">
    <input type="radio" name="admin-accent" value={props.choice.id} checked={props.appearance.accent === props.choice.id} onChange={props.appearance.changeAccent}
      data-agent-element={"appearance-accent-" + props.choice.id} data-agent-role="field" data-agent-label={t('{name} accent', { name: label })} />
    <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: "var(--jini-radius-pill)", border: "1px solid var(--jini-control-border)", background: props.choice.swatch[props.appearance.scheme] ?? `var(--jini-theme-${props.appearance.scheme}-primary)` }} />{label}
  </label>;
}
