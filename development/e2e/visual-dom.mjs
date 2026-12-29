// Runs in the browser. Use rendered text and hit testing, never screenshot pixels.
export function inspectDom({ dark }) {
  const problems = new Set();
  const viewport = document.documentElement;
  const bounds = { width: viewport.clientWidth, height: viewport.clientHeight };
  // Dispatch wording includes its inflections ("dispatching" is a raw job state).
  const jargon = /\b(?:MCP|BYOK|dispatch\w*|runtime|idempotency)\b|Cost unknown/i;
  // Internal identifiers: UUIDs, digests, the extension namespace, server job handlers
  // ("alerts.evaluate") and OM tool names ("om_jobs_list").
  const rawId = /\b(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{40,64}|io\.github\.ainsep\.[\w.-]+|(?:alerts|forms|creative|campaign|media|measure|organic|agent-plugin|jobs)\.[a-z][\w.-]*|om_[a-z0-9_]+)\b/i;
  // Observability is where a person looks up what ran, so its table shows request, job and tool names as they are.
  const allow = 'details, [data-e2e-fixture], [data-planned-sketch], .observability-table, .jini-obs-table';
  const root = document.querySelector('main[data-agent-page]');
  if (!root) return ['Studio route has no main region'];
  if (viewport.scrollWidth > bounds.width + 2) problems.add('Document overflows horizontally');
  for (const element of root.querySelectorAll('*')) inspectElement({ element });
  return [...problems];

  function inspectElement({ element }) {
    if (!(element instanceof HTMLElement) || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
    if (element.closest('details:not([open]), [aria-hidden="true"]')) return;
    const style = getComputedStyle(element);
    const own = Array.from(element.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(' ').trim();
    const label = element.getAttribute('aria-label') ?? '';
    const copy = (own + ' ' + label).trim();
    if (!copy) return;
    if (!element.closest(allow) && (jargon.test(copy) || rawId.test(copy))) problems.add('Internal copy: ' + copy.slice(0, 110));
    if (dark && own && !element.closest(':disabled, [aria-disabled="true"]')) checkContrast({ element, style, own });
    if (element.matches('a[href], button, input, select, [role=tab]')) checkControl({ element, copy });
  }
  function checkControl({ element, copy }) {
    const rect = element.getBoundingClientRect();
    // Only audit the portion that is currently in the scrolling viewport.
    if (rect.width <= 2 || rect.height <= 2 || rect.top < 0 || rect.bottom > bounds.height) return;
    if (rect.left < -2 || rect.right > bounds.width + 2) {
      problems.add('Control overflows: ' + copy.slice(0, 90));
      return;
    }
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (hit && !element.contains(hit) && !hit.contains(element)) problems.add('Control is covered: ' + copy.slice(0, 90));
  }

  function checkContrast({ element, style, own }) {
    if (element.closest('canvas, svg, [data-planned-sketch]') || style.backgroundClip === 'text') return;
    const background = solidBackground({ element });
    const fg = rgb({ value: style.color });
    if (!background || !fg || fg[3] === 0) return;
    const a = luminance({ values: composite({ front: fg, back: background }) });
    const b = luminance({ values: background });
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(style.fontSize);
    const minimum = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio + 0.1 < minimum) problems.add('Contrast ' + ratio.toFixed(2) + ' < ' + minimum + ': ' + own.slice(0, 90));
  }

  function solidBackground({ element }) {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1) return undefined;
      const layer = rgb({ value: style.backgroundColor });
      if (!layer || layer[3] === 0) continue;
      layers.unshift(layer);
      if (layer[3] === 1) break;
    }
    if (layers[0]?.[3] !== 1) return undefined;
    let back = layers.shift();
    for (const front of layers) back = composite({ front, back });
    return back;
  }

  function rgb({ value }) {
    const channels = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(value);
    return channels && [Number(channels[1]), Number(channels[2]), Number(channels[3]), Number(channels[4] ?? 1)];
  }

  function composite({ front, back }) {
    return [mix({ index: 0, front, back }), mix({ index: 1, front, back }), mix({ index: 2, front, back })];
  }
  function mix({ index, front, back }) {
    return back[index] * (1 - front[3]) + front[index] * front[3];
  }

  function luminance({ values }) {
    return 0.2126 * linear({ channel: values[0] }) + 0.7152 * linear({ channel: values[1] }) + 0.0722 * linear({ channel: values[2] });
  }

  function linear({ channel }) {
    const unit = channel / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }
}
