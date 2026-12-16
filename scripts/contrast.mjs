// WCAG 2.x contrast check of the design tokens as actually resolved by the browser from the built CSS (apps/web/dist/app.css).
// Text pairs need 4.5:1; chart/graphic colours against the card surface need 3:1. Exit code 1 on any failure.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const require = createRequire(import.meta.url); const pw = require(require.resolve('playwright', { paths: [process.cwd(), process.env.SITEBID_TOOLS ?? '/opt/npm-tools/node_modules'] }));
const css = readFileSync(join(process.cwd(), 'apps/web/dist/app.css'), 'utf8');
const browser = await pw.chromium.launch(); const page = await browser.newPage(); await page.setContent('<html><body><div id="p"></div></body></html>'); await page.addStyleTag({ content: css });
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const TEXT = [['text', 'bg'], ['text', 'panel'], ['muted', 'bg'], ['muted', 'panel'], ['brand', 'panel'], ['on-brand', 'brand'], ['good', 'panel'], ['warn', 'panel'], ['bad', 'panel'], ['info', 'panel'], ['side-text', 'side-bg'], ['side-text-strong', 'side-bg']];
const GFX = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((c) => [c, 'panel']);
let fail = 0, n = 0; const rows = [];
for (const realm of ['customer', 'owner']) for (const theme of ['light', 'dark']) {
  const vals = await page.evaluate(([realm, theme]) => { const h = document.documentElement; if (realm === 'owner') h.dataset.realm = 'owner'; else delete h.dataset.realm; h.dataset.theme = theme; const cs = getComputedStyle(h); const probe = document.getElementById('p'); const out = {}; for (const k of ['text', 'bg', 'panel', 'muted', 'brand', 'on-brand', 'good', 'warn', 'bad', 'info', 'side-text', 'side-bg', 'side-text-strong', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']) { probe.style.color = ''; probe.style.color = `var(--${k})`; const m = getComputedStyle(probe).color.match(/[\d.]+/g); out[k] = m ? m.slice(0, 3).map(Number) : null; } return out; }, [realm, theme]);
  for (const [fg, bg, min] of [...TEXT.map((p) => [...p, 4.5]), ...GFX.map((p) => [...p, 3])]) { if (!vals[fg] || !vals[bg]) { rows.push(`MISSING ${realm}/${theme} ${fg}/${bg}`); fail++; continue; } const r = ratio(vals[fg], vals[bg]); n++; const ok = r >= min; if (!ok) fail++; rows.push(`${ok ? 'PASS' : 'FAIL'}  ${realm}/${theme}  ${fg} on ${bg}  ${r.toFixed(2)}:1 (min ${min})`); }
}
console.log(rows.join('\n')); console.log(`\n${n - fail}/${n} pairs meet the threshold`); await browser.close(); process.exit(fail ? 1 : 0);
