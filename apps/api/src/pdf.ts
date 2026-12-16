/** Minimal dependency-free PDF writer: text pages in Helvetica/Helvetica-Bold (WinAnsi). Enough for proposals and reports. */
export interface PdfLine { text: string; bold?: boolean; size?: number; indent?: number; gap?: number }
const W = 595.28, H = 841.89, M = 56;
const enc = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/•/g, '*').replace(/[^\x20-\x7e -ÿ]/g, '?').replace(/[\\()]/g, (c) => '\\' + c);
const widthOf = (s: string, size: number) => s.length * size * 0.5; // conservative average glyph width for wrapping
function wrap(text: string, size: number, maxW: number): string[] {
  const out: string[] = []; for (const para of text.split('\n')) { let cur = ''; for (const w of para.split(/\s+/)) { const t = cur ? cur + ' ' + w : w; if (widthOf(t, size) > maxW && cur) { out.push(cur); cur = w; } else cur = t; } out.push(cur); } return out;
}
export function buildPdf(title: string, lines: PdfLine[], footer = ''): Buffer {
  const pages: string[] = []; let y = H - M; let ops: string[] = [];
  const flush = () => { if (footer) ops.push(`BT /F1 8 Tf ${M} ${M / 2} Td (${enc(footer)}) Tj ET`); pages.push(ops.join('\n')); ops = []; y = H - M; };
  for (const l of lines) {
    const size = l.size ?? 10.5; const lead = size * 1.4; const indent = l.indent ?? 0;
    y -= l.gap ?? 0;
    for (const part of wrap(l.text, size, W - 2 * M - indent)) { if (y - lead < M + 14) flush(); ops.push(`BT /${l.bold ? 'F2' : 'F1'} ${size} Tf ${M + indent} ${y.toFixed(2)} Td (${enc(part)}) Tj ET`); y -= lead; }
  }
  flush();
  const objs: string[] = []; const add = (s: string) => { objs.push(s); return objs.length; };
  const cat = add(''), pagesObj = add(''), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const p of pages) { const c = add(`<< /Length ${Buffer.byteLength(p, 'latin1')} >>\nstream\n${p}\nendstream`); kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${c} 0 R /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> >>`)); }
  const info = add(`<< /Title (${enc(title)}) /Producer (SITEBID PRO) >>`);
  objs[cat - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`; objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n'; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
