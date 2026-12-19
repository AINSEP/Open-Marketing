import { useT } from '@jini-ai/ui';
import type { useAppearance } from "../../shared/ui/index.js";
import { ACCENTS } from "../../themes/registry.js";

type Appearance = ReturnType<typeof useAppearance>;

/** One device-local picker; native radios provide focus, arrow keys and checked semantics. */
export function AppearancePicker(props: { appearance: Appearance }) {
  const t = useT();
  return <section className="settings-card appearance-card" aria-label={t('Appearance')}>
    <span className="eyebrow">{t('DEVICE PREFERENCES')}</span>
    <fieldset style={{ display: "flex", flexWrap: "wrap", gap: 12, border: 0, padding: 0, minWidth: 0 }}>
      <legend>{t('Theme')}</legend>
      {renderThemeChoices(props)}
    </fieldset>
    <div className="appearance-control">
      <label htmlFor="appearance-pack-file">{t('Install theme pack')}</label>
      <input id="appearance-pack-file" type="file" accept=".json,application/json" onChange={props.appearance.uploadPack} />
    </div>
    {props.appearance.packError && <p role="alert">{t(props.appearance.packError)}</p>}
    <div className="appearance-control"><label htmlFor="appearance-mode">{t('Appearance')}</label>
      <select className="jini-input" data-agent-element="appearance-mode" data-agent-role="field" data-agent-label={t('Appearance')} id="appearance-mode" value={props.appearance.preference} onChange={props.appearance.change}>
        <option value="system">{t('System')}</option><option value="light">{t('Light')}</option><option value="dark">{t('Dark')}</option>
      </select></div>
    <p className="muted">{t('System follows your device’s light or dark appearance.')}</p>
    {!props.appearance.activePack && <fieldset style={{ display: "flex", flexWrap: "wrap", gap: 16, border: 0, padding: 0, minWidth: 0 }}>
      <legend>{t('Accent')}</legend>
      <AccentChoice appearance={props.appearance} choice={ACCENTS.default} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.green} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.blue} />
      <AccentChoice appearance={props.appearance} choice={ACCENTS.violet} />
    </fieldset>}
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
    <button type="button" onClick={props.appearance.removePack.bind(null, { id: props.pack.id })} aria-label={t('Remove {name}', { name: props.pack.name })}>{t('Remove')}</button>
  </div>;
}

/** Preview colours are registry samples, never style values from storage or user input. */
function ThemeChoice(props: { appearance: Appearance; theme: Appearance["themes"][number] }) {
  const t = useT();
  const label = props.theme.label === 'OM Ink' ? props.theme.label : t(props.theme.label);
  return <label style={{ display: "grid", gap: 8, padding: 12, borderRadius: "var(--jini-radius-sm)", border: "1px solid var(--jini-control-border)", cursor: "pointer" }}>
    <span aria-hidden="true" data-theme-preview={props.theme.id} data-scheme={props.appearance.scheme} style={{ display: "block", width: 120, height: 64, padding: 8, borderRadius: "var(--jini-radius-sm)", background: props.theme.preview[props.appearance.scheme].bg }}>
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
  return <label style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 44, cursor: "pointer" }}>
    <input type="radio" name="admin-accent" value={props.choice.id} checked={props.appearance.accent === props.choice.id} onChange={props.appearance.changeAccent}
      data-agent-element={"appearance-accent-" + props.choice.id} data-agent-role="field" data-agent-label={t('{name} accent', { name: label })} />
    <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: "var(--jini-radius-pill)", border: "1px solid var(--jini-control-border)", background: props.choice.swatch[props.appearance.scheme] ?? `var(--jini-theme-${props.appearance.scheme}-primary)` }} />{label}
  </label>;
}
