# Visual design system — SITEBID PRO 3.1

Files: `apps/web/src/tokens.css` (tokens), `premium.css` (component refinements, motion, charts), `styles.css` (3.0 base components), `charts.tsx` (chart kit). Everything below describes what is actually in those files.

## Direction
Calm, dense-but-legible enterprise tooling: a deep slate "obsidian" sidebar with a thin active marker, light grey-blue canvas, white cards with 1 px borders and very soft elevation, tabular numerals for all figures. **Two realms** share the system but are visibly distinct: the **customer workspace** uses a teal brand (`--brand-600 #0e7490`); the **owner console** (`<html data-realm="owner">`) uses indigo (`#5b3fd1`), a darker violet-black sidebar and a persistent purple "Platform owner console — privileged operations are audited" ribbon. No decorative gradients, no glassmorphism.

## Tokens
* **Type**: Inter (fallback chain includes Noto Naskh Arabic for Arabic); scale 12/13/15/17/20/24/30/38 px (`--fs-xs … --fs-3xl`), weights 430/550/650/750, tight line-height 1.2 for headings, 1.5 body; `font-variant-numeric: tabular-nums` on KPIs, tables and key/value values.
* **Spacing**: 4 px grid (`--s1…--s12` = 4…48 px). **Radius**: 6/8/10/12/16 px and pill. **Elevation**: `--e1` (cards), `--e2` (menus), `--e3` (modals, drawers).
* **Colour**: brand ramp 50–900; surfaces `--bg/--panel/--panel2/--panel3`; text `--text/--muted`; lines; status `--good/--warn/--bad/--info` with matching soft backgrounds; categorical chart palette `--c1…--c6` plus `--c-forecast`. Light and dark values are defined for both realms (`prefers-color-scheme` plus an explicit `data-theme` toggle persisted in `localStorage`).
* **Motion**: `--ease cubic-bezier(.2,.7,.2,1)`, durations 120/200/380 ms.

## Components and states
Buttons (default, primary, danger, ghost, busy with spinner, press feedback), inputs (focus ring `--brand-ring`), selects, tabs, segmented controls, tables (sticky header, hover row, keyboard-focusable clickable rows, `aria-sort` on sortable headers), cards, KPI tiles (value, delta vs previous period, basis tag, sample size, note), status badges, toasts, modals (focus trap, Escape, focus restore), right-hand drawers (owner), meters (progress bars with `role=progressbar`), skeleton loaders, empty/error states with retry, command palette, language selector, skip link.
**Basis tags** are part of the system: ACTUAL (green), ESTIMATED (blue), PROJECTED (violet), SIMULATED (neutral) — they appear on every KPI and chart so computed, estimated and projected numbers are never visually conflated.

## Charts (`charts.tsx`, d3-scale/d3-shape, SVG)
Line/area/stacked/band (forecast interval), bar (grouped, stacked, horizontal), donut, funnel, scatter/bubble, heatmap, waterfall, radar, gauge, histogram (bar). Every chart: hover **and keyboard-focus** tooltips, clickable marks for drill-down, toggleable legend, "Table" view (accessible alternative), CSV export, basis tag, `n =` sample size, empty state with the reason, axis text scaled so it stays ≥ 11 px in narrow cards, tick marks thinned to whole numbers for small counts.

## Motion
Page/card entrance (380 ms rise + fade, `backwards` fill so no lingering transform), count-up on KPI numbers, line "draw" and bar "grow" animations, sidebar active-marker grow, menu/toast/modal/drawer transitions, expandable sections. **`@media (prefers-reduced-motion: reduce)` disables every animation and transition** (verified in the browser suite: computed entrance animation duration 0 ms). No continuous/looping animations.

## Responsive
Breakpoint 860 px: sidebar becomes an off-canvas panel, bottom navigation appears (customer), KPI grid reflows, drawers become full width, search collapses to an icon, language selector shrinks. The browser suite asserts no horizontal page scroll at 1360, 820 and 390 px for analytics and for the owner overview/tenants/plans screens, and in Arabic (RTL).

## RTL / i18n
`<html dir="rtl" lang="ar">` flips the layout using logical properties (`inline-start/end`, `border-inline-*`); the skip link is hidden with a transform (a far-negative `left` created a scrollbar in RTL — found and fixed). Numbers, dates and currency use `Intl` with the selected locale (`en-US, fr-FR, de-DE, es-ES, ar`).

## Accessibility measurements
* `scripts/contrast.mjs` resolves the real computed tokens from the built CSS for both realms in light and dark and checks 12 text pairs (≥ 4.5:1) and 6 chart colours vs card surface (≥ 3:1): result in `FINAL_QA_REPORT_3.1.md`. It does **not** check tinted badge backgrounds, hover states, or text drawn over chart marks.
* Keyboard: skip link is the first tab stop; every tab stop in the owner console shows a visible focus indicator; chart marks are focusable and show tooltips on focus.
* Not done: a screen-reader pass, an automated axe-core run (not installable offline), colour-blind simulation of the palette, a full WCAG 2.2 audit.

## Visual QA performed
Screenshots captured by the browser suites at desktop (1360×860), tablet (820×1100) and mobile (390×844), light and dark, for customer analytics (5 tabs), Arabic and French shells, and every owner screen; reviewed by the developer. Defects found this way and fixed: stray "0" rendered above the shell, stretched basis badges, oversized "Not enough data" text, drawer positioned inside an animated ancestor, unreadable 5 px chart axis text, duplicate integer ticks, RTL horizontal scroll. This was a self-review, not a usability study; there is no visual-regression baseline.
