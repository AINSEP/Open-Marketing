/** A system light/dark palette is available before Studio loads the workspace theme. */
export const signInStyles = `
:root {
  color-scheme: light dark;
  --jini-bg: Canvas;
  --jini-text: CanvasText;
  --jini-panel-border: GrayText;
  --jini-space-6: 1.5rem;
  --jini-radius-lg: 0.75rem;
}
body { color: var(--jini-text); background: var(--jini-bg); font: 1rem/1.5 system-ui, sans-serif; margin: 0; }
main { max-inline-size: 38rem; border: 1px solid var(--jini-panel-border); border-radius: var(--jini-radius-lg);
  padding: var(--jini-space-6); margin: var(--jini-space-6) auto; }
li + li { margin-block-start: 0.5em; }
`;
