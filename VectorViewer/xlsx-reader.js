/* xlsx-reader.js — อ่านไฟล์ .xlsx และ .csv โดยไม่ใช้ไลบรารีภายนอก (เปิดออฟไลน์ได้)
 *
 * .xlsx = ไฟล์ zip ของ XML ; ใช้ DecompressionStream('deflate-raw') ของเบราว์เซอร์/Node แกะ zip เอง
 * คืนค่า readXlsx(arrayBuffer) -> { sheetName, rows, formulas }
 *   rows     : array ของ array ค่าเซลล์ (ตัวเลข / ข้อความ / null) แถวแรก = หัวตาราง
 *   formulas : { ชื่อคอลัมน์: ข้อความสูตรของแถวข้อมูลแรก } (เอาไว้ดึงค่า K ของ PQCAL_EX)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XlsxReader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  let inflateImpl = async function (u8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('เบราว์เซอร์นี้ไม่รองรับการแกะไฟล์ .xlsx (ไม่มี DecompressionStream) — ให้บันทึกเป็น .csv แล้วนำเข้าแทน');
    }
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  const setInflate = fn => { inflateImpl = fn; };

  // ------------------------------------------------------------------ zip
  function listZip(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ไม่ใช่ไฟล์ .xlsx (ไม่พบโครงสร้าง zip)');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder('utf-8');
    const entries = new Map();
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('zip central directory เสียหาย');
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      entries.set(name, { method, csize, lho });
      p += 46 + nlen + elen + clen;
    }
    return { u8, dv, entries };
  }
  async function extract(zip, name) {
    const e = zip.entries.get(name);
    if (!e) return null;
    const { u8, dv } = zip;
    if (dv.getUint32(e.lho, true) !== 0x04034b50) throw new Error('zip local header เสียหาย: ' + name);
    const start = e.lho + 30 + dv.getUint16(e.lho + 26, true) + dv.getUint16(e.lho + 28, true);
    const data = u8.subarray(start, start + e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return inflateImpl(data);
    throw new Error('zip ใช้วิธีบีบอัดที่ไม่รองรับ (' + e.method + ')');
  }
  const text = u8 => new TextDecoder('utf-8').decode(u8);

  // ------------------------------------------------------------------ xml helpers
  function unescapeXml(s) {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (m, g) => {
      if (g[0] === '#') return String.fromCodePoint(g[1] === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10));
      return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[g];
    });
  }
  function colIndex(ref) {
    const m = /^([A-Z]+)/.exec(ref);
    let n = 0;
    for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }
  const attr = (attrs, name) => {
    const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs);
    return m ? m[1] : null;
  };
  const textOf = xml => {
    let out = '', m;
    const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    while ((m = re.exec(xml))) out += unescapeXml(m[1]);
    return out;
  };

  function parseSharedStrings(xml) {
    const out = [];
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
    let m;
    while ((m = re.exec(xml))) out.push(m[1] ? textOf(m[1]) : '');
    return out;
  }

  function parseSheet(xml, shared) {
    const rows = [];
    const formulas = {};   // key: "ref" -> สูตร (เก็บเฉพาะแถว 2)
    const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const rAttr = attr(rm[1], 'r');
      const rowNum = rAttr ? parseInt(rAttr, 10) : rows.length + 1;
      const cells = [];
      if (rm[2]) {
        const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
        let cm;
        while ((cm = cRe.exec(rm[2]))) {
          const ref = attr(cm[1], 'r');
          const t = attr(cm[1], 't');
          const body = cm[2] || '';
          const ci = ref ? colIndex(ref) : cells.length;
          const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
          let val = null;
          if (t === 'inlineStr') { const im = /<is>([\s\S]*?)<\/is>/.exec(body); val = im ? textOf(im[1]) : ''; }
          else if (vm && vm[1] !== '') {
            const raw = vm[1];
            if (t === 's') val = shared[parseInt(raw, 10)];
            else if (t === 'str') val = unescapeXml(raw);
            else if (t === 'b') val = raw === '1';
            else if (t === 'e') val = null;
            else if (t === 'd') val = unescapeXml(raw);
            else { const x = Number(raw); val = isFinite(x) ? x : null; }
          }
          if (rowNum === 2) {
            const fm = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body);
            if (fm) formulas[ci] = '=' + unescapeXml(fm[1]);
          }
          while (cells.length < ci) cells.push(null);
          cells[ci] = val;
        }
      }
      while (rows.length < rowNum - 1) rows.push([]);
      rows[rowNum - 1] = cells;
    }
    return { rows, formulas };
  }

  async function readXlsx(buf) {
    const zip = listZip(buf);
    const wbXml = await extract(zip, 'xl/workbook.xml');
    if (!wbXml) throw new Error('ไม่ใช่ไฟล์ .xlsx (ไม่พบ xl/workbook.xml)');
    const wb = text(wbXml);
    const sm = /<sheet\b([^>]*)\/?>/.exec(wb);
    if (!sm) throw new Error('ไม่พบชีตในไฟล์');
    const sheetName = unescapeXml(attr(sm[1], 'name') || 'Sheet1');
    const rid = attr(sm[1], 'r:id');
    let target = 'worksheets/sheet1.xml';
    const relsXml = await extract(zip, 'xl/_rels/workbook.xml.rels');
    if (relsXml && rid) {
      const re = /<Relationship\b([^>]*)\/?>/g; let m;
      while ((m = re.exec(text(relsXml)))) if (attr(m[1], 'Id') === rid) { target = attr(m[1], 'Target'); break; }
    }
    const sheetPath = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const sheetXml = await extract(zip, sheetPath);
    if (!sheetXml) throw new Error('ไม่พบข้อมูลชีต: ' + sheetPath);
    const ssXml = await extract(zip, 'xl/sharedStrings.xml');
    const shared = ssXml ? parseSharedStrings(text(ssXml)) : [];
    const { rows, formulas } = parseSheet(text(sheetXml), shared);
    // formulas ตามชื่อคอลัมน์ (หัวตารางแถวแรก)
    const header = rows[0] || [];
    const byName = {};
    for (const [ci, f] of Object.entries(formulas)) {
      const name = header[+ci];
      if (name != null) byName[String(name).trim()] = f;
    }
    return { sheetName, rows, formulas: byName };
  }

  // ------------------------------------------------------------------ csv
  function parseCsv(str) {
    if (str.charCodeAt(0) === 0xfeff) str = str.slice(1);
    const firstLine = str.split(/\r?\n/, 1)[0] || '';
    const counts = { ',': 0, ';': 0, '\t': 0 };
    for (const ch of firstLine) if (ch in counts) counts[ch]++;
    const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const rows = [];
    let row = [], field = '', inQ = false;
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (inQ) {
        if (c === '"') { if (str[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
        else field += c;
      } else if (c === '"') inQ = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && str[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
    return rows.map(r => r.map(v => (v === '' ? null : v)));
  }

  return { readXlsx, parseCsv, setInflate };
});
