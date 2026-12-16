/** Customer-document privacy scan: internal cost/margin/overhead/supplier terms and figures must never reach customer-facing output. */
export interface Finding { rule: string; match: string }
export interface Secrets { amountsMinor: number[]; currency?: string; decimals?: number }

const TERMS: [string, RegExp][] = [
  ['labor_cost', /\b(labou?r\s+(cost|rate|burden)|wages?|hourly\s+(cost|rate|wage)|employer\s+(cost|burden|taxes)|payroll)\b/i],
  ['margin', /\b(gross\s+margin|profit\s+margin|net\s+margin|margin|mark-?up|profit|walk-?away|break-?even)\b/i],
  ['overhead', /\b(overhead|contingency\s+(reserve|allowance)|burden\s+rate)\b/i],
  ['cost_basis', /\b(our\s+cost|cost\s+price|cost\s+basis|unit\s+cost|cost\s+per\s+(hour|crew|unit)|direct\s+cost|total\s+cost|internal\s+cost|cost\s+plus)\b/i],
  ['supplier', /\b(supplier\s+(price|cost|invoice)|vendor\s+(price|cost)|wholesale|purchase\s+price)\b/i],
  ['confidential', /\b(internal\s+only|confidential\s+financial|do\s+not\s+share)\b/i],
];
function variants(minor: number, decimals = 2): string[] {
  const major = minor / 10 ** decimals; const fixed = major.toFixed(decimals); const [i, f] = fixed.split('.');
  const grouped = Number(i).toLocaleString('en-US'); const g2 = Number(i).toLocaleString('de-DE'); const out = new Set<string>([`${i}.${f}`, `${grouped}.${f}`, `${g2},${f}`, `${i},${f}`]);
  if (/^0+$/.test(f ?? '')) { out.add(grouped); out.add(i!); } // whole amounts: "12,000" and "12000"
  return [...out];
}
export function scanCustomerText(text: string, secrets: Secrets = { amountsMinor: [] }): Finding[] {
  const out: Finding[] = [];
  for (const [rule, re] of TERMS) { const m = re.exec(text); if (m) out.push({ rule, match: m[0] }); }
  for (const a of new Set(secrets.amountsMinor)) {
    if (!(a >= 10000)) continue; // ignore trivial amounts that could coincide with ordinary text
    for (const v of variants(a, secrets.decimals ?? 2)) {
      const re = new RegExp(`(^|[^0-9.,])${v.replace(/[.,]/g, (c) => '\\' + c)}($|[^0-9]|[.,](?![0-9]))`);
      if (re.test(text)) { out.push({ rule: 'internal_figure', match: v }); break; }
    }
  }
  return out;
}
export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
