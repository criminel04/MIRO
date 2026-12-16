export interface Fmt { locale: string; currency: string; timeZone: string; unit: 'imperial' | 'metric' }
export let fmt: Fmt = { locale: 'en-US', currency: 'USD', timeZone: 'UTC', unit: 'imperial' };
export const setFmt = (f: Partial<Fmt>) => { fmt = { ...fmt, ...f }; };
const safe = <T,>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };
export const money = (minor: number | null | undefined) => minor == null ? '—' : safe(() => new Intl.NumberFormat(fmt.locale, { style: 'currency', currency: fmt.currency }).format(minor / 100), String(minor / 100));
export const num = (n: number | null | undefined, d = 1) => n == null ? '—' : safe(() => new Intl.NumberFormat(fmt.locale, { maximumFractionDigits: d }).format(n), String(n));
export const pct = (r: number | null | undefined) => r == null ? '—' : safe(() => new Intl.NumberFormat(fmt.locale, { style: 'percent', maximumFractionDigits: 1 }).format(r), `${(r * 100).toFixed(1)}%`);
export const date = (s: string | null | undefined) => !s ? '—' : safe(() => new Intl.DateTimeFormat(fmt.locale, { dateStyle: 'medium', timeZone: fmt.timeZone }).format(new Date(s)), s);
export const dateTime = (s: string | null | undefined) => !s ? '—' : safe(() => new Intl.DateTimeFormat(fmt.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: fmt.timeZone }).format(new Date(s)), s);
export const label = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/, (c) => c.toUpperCase());
export const isRtl = (locale: string) => /^(ar|he|fa|ur)\b/.test(locale);
