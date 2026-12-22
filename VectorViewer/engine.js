/* engine.js — แกนคำนวณของ VectorViewer (ไม่แตะ DOM ใช้ได้ทั้งในเบราว์เซอร์และ Node)
 *
 * แนวคิด
 *  1) แปลงมุมที่มิเตอร์รายงานเป็นมุมเวกเตอร์ CCW   : มุม = (360 − ค่ารายงาน) mod 360
 *  2) จัดกลุ่มแถว : ok (U1–U3 ≈ 60°) / yopen (U1–U3 ≈ 180° = VT เฟส Y ขาด) / other / outage (V = 0)
 *  3) แก้แรงดันของแถว yopen : สร้าง Vry, Vby จริงกลับจาก Vrb = U1 − U3 (ไม่ขึ้นกับจุดร่วมที่ลอย)
 *  4) คำนวณ P/Q ต่อ element แล้วรวม : P = P_R + P_B, Q = Q_R + Q_B, kWh = P·ชั่วโมงต่อช่วง
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VectorEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RAD = Math.PI / 180;
  const norm360 = a => ((a % 360) + 360) % 360;
  const wrap180 = a => norm360(a + 180) - 180;
  const vecang = lag => norm360(360 - lag);

  // ------------------------------------------------------------------ คอลัมน์
  // key, ชื่อที่รู้จัก (ตัวแรก = ชื่อใน PQCAL_EX), คำอธิบาย, จำเป็นหรือไม่
  const FIELDS = [
    { key: 'time',   names: ['enddatetime', 'Clock'],                          th: 'เวลาปลายช่วง 15 นาที',                         req: true },
    { key: 'v1',     names: ['V1_avg', 'L1 Voltage', 'Voltage L1 average'],    th: 'แรงดัน U1 (Vry) เฉลี่ย (V ทุติยภูมิ)',          req: true },
    { key: 'v3',     names: ['V3_avg', 'L3 Voltage', 'Voltage L3 average'],    th: 'แรงดัน U3 (Vby) เฉลี่ย (V ทุติยภูมิ)',          req: true },
    { key: 'i1avg',  names: ['I1_avg', 'L1 Current'],                          th: 'กระแส Ir เฉลี่ย 15 นาที (A)',                   req: true },
    { key: 'i3avg',  names: ['I3_avg', 'Current L3 average', 'L3 Current'],    th: 'กระแส Ib เฉลี่ย 15 นาที (A)',                   req: true },
    { key: 'i1inst', names: ['I1', 'Current L1'],                              th: 'กระแส Ir ขณะวัด (A) — ทางเลือก',                req: false },
    { key: 'i3inst', names: ['I3', 'Current L3'],                              th: 'กระแส Ib ขณะวัด (A) — ทางเลือก',                req: false },
    { key: 'a1',     names: ['Angle_L1', 'Angle_L1(Between CurrentA and Voltage)'], th: 'มุม Ir เทียบ U1 (deg)',                   req: true },
    { key: 'a3',     names: ['Angle_L3', 'Angle_L3(Between CurrentA and Voltage)'], th: 'มุม Ib เทียบ U3 (deg)',                   req: true },
    { key: 'u13',    names: ['AngleU1U3', 'Angle Between U1 And U3'],          th: 'มุมระหว่าง U1 กับ U3 (deg) ปกติ ≈ 300',         req: true },
    { key: 'u12',    names: ['AngleU1U2', 'Angle Between U1 And U2'],          th: 'มุม U1 เทียบ U2 (ref) — 360 = U1 อยู่ที่ 0°',   req: false },
    { key: 'pf1avg', names: ['PF1_avg', 'Power factor L1 average'],            th: 'PF เฉลี่ย R (ขนาด 0–1) — ใช้ประมาณมุมกระแส (ค่าเริ่มต้น)', req: false },
    { key: 'pf3avg', names: ['PF3_avg', 'Power factor L3 average'],            th: 'PF เฉลี่ย B (ขนาด 0–1) — ใช้ประมาณมุมกระแส (ค่าเริ่มต้น)', req: false },
    { key: 'pfavg',  names: ['PF_avg', 'Power factor average'],                th: 'PF รวมเฉลี่ยของมิเตอร์ — ใช้ตรวจสอบตัวประมาณ',  req: false },
    { key: 'pf1',    names: ['PF1', 'Power factor Rphase'],                    th: 'PF มีเครื่องหมาย ของ R ขณะวัด — ใช้แสดงเทียบ',  req: false },
    { key: 'pf3',    names: ['PF3', 'Power factor Bphase'],                    th: 'PF มีเครื่องหมาย ของ B ขณะวัด — ใช้แสดงเทียบ',  req: false },
    { key: 'meter',  names: ['Meter number'],                                  th: 'หมายเลขมิเตอร์',                                 req: false },
  ];

  function mapColumns(header) {
    const norm = header.map(h => String(h == null ? '' : h).trim());
    const lower = norm.map(h => h.toLowerCase());
    const map = {};
    for (const f of FIELDS) {
      let idx = -1;
      for (const n of f.names) { idx = norm.indexOf(n); if (idx >= 0) break; }
      if (idx < 0) for (const n of f.names) { idx = lower.indexOf(n.toLowerCase()); if (idx >= 0) break; }
      if (idx >= 0) map[f.key] = idx;
    }
    const missing = FIELDS.filter(f => f.req && !(f.key in map)).map(f => f.names[0]);
    return { map, missing };
  }

  // หาแถวหัวตารางภายใน 10 แถวแรก (ไฟล์ PQCAL_EX อยู่แถวแรก)
  function findHeaderRow(rows) {
    let best = -1, bestScore = -1;
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const { map } = mapColumns(rows[i] || []);
      const score = Object.keys(map).length;
      if (score > bestScore) { best = i; bestScore = score; }
    }
    return best;
  }

  // ------------------------------------------------------------------ เวลา
  // คืน "นาทีนับจาก epoch (UTC)" — ใช้เป็นเวลาท้องถิ่นตรง ๆ ไม่แปลงโซนเวลา
  function parseTime(v) {
    if (v == null || v === '') return NaN;
    if (v instanceof Date) return Math.round(v.getTime() / 60000);
    if (typeof v === 'number') return (v > 20000 && v < 100000) ? Math.round((v - 25569) * 1440) : NaN;
    const s = String(v).trim().replace(/\s+/g, ' ');
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?$/);   // dd/mm/yyyy [hh:mm[:ss]]
    if (m) return Math.round(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)) / 60000);
    m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T-](\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?/);   // yyyy-mm-dd [hh:mm[:ss]]
    if (m) return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) / 60000);
    return NaN;
  }
  const fmtMin = min => new Date(min * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const fmtDay = min => new Date(min * 60000).toISOString().slice(0, 10);

  // ------------------------------------------------------------------ ชุดข้อมูล
  const toNum = v => {
    if (v == null || v === '') return NaN;
    if (typeof v === 'number') return v;
    return parseFloat(String(v).replace(/,/g, ''));
  };

  // header: ชื่อคอลัมน์ , rows: array ของ array ค่า ; opts.meter เลือกมิเตอร์
  function buildDataset(header, rows, opts) {
    opts = opts || {};
    const { map, missing } = mapColumns(header);
    if (missing.length) {
      const err = new Error('ไฟล์ขาดคอลัมน์ที่จำเป็น: ' + missing.join(', '));
      err.missing = missing; err.header = header;
      throw err;
    }
    const keys = ['v1', 'v3', 'i1avg', 'i3avg', 'i1inst', 'i3inst', 'a1', 'a3', 'u13', 'u12', 'pf1', 'pf3', 'pf1avg', 'pf3avg', 'pfavg'];
    const need = ['v1', 'v3', 'i1avg', 'i3avg', 'a1', 'a3', 'u13'];
    const recs = [];
    let dropped = 0;
    const meterCount = new Map();
    for (const r of rows) {
      if (!r) continue;
      const t = parseTime(r[map.time]);
      if (!isFinite(t)) { if (r.some(x => x != null && x !== '')) dropped++; continue; }
      const o = { t };
      let bad = false;
      for (const k of keys) {
        o[k] = (k in map) ? toNum(r[map[k]]) : NaN;
        if (need.includes(k) && !isFinite(o[k])) bad = true;
      }
      if (bad) { dropped++; continue; }
      o.meter = ('meter' in map && r[map.meter] != null) ? String(r[map.meter]).trim().replace(/\.0$/, '') : '';
      meterCount.set(o.meter, (meterCount.get(o.meter) || 0) + 1);
      recs.push(o);
    }
    const meters = [...meterCount.keys()].filter(Boolean);
    const meter = opts.meter && meters.includes(String(opts.meter)) ? String(opts.meter) : (meters[0] || '');
    let use = meters.length > 1 ? recs.filter(o => o.meter === meter) : recs;
    // เรียงเวลา + ตัดเวลาซ้ำ
    let sorted = true;
    for (let i = 1; i < use.length; i++) if (use[i].t < use[i - 1].t) { sorted = false; break; }
    if (!sorted) use = use.slice().sort((a, b) => a.t - b.t);
    const uniq = [];
    for (const o of use) {
      if (uniq.length && uniq[uniq.length - 1].t === o.t) { dropped++; continue; }
      uniq.push(o);
    }
    if (!uniq.length) throw new Error('ไม่มีแถวข้อมูลที่ใช้ได้');

    const n = uniq.length;
    const ds = { n, map, meter, meters, dropped, hasU12: 'u12' in map, hasInst: 'i1inst' in map && 'i3inst' in map,
                 hasPF: 'pf1' in map && 'pf3' in map, hasPFavg: 'pf1avg' in map && 'pf3avg' in map, hasPFtot: 'pfavg' in map, K: null };
    ds.tmin = new Float64Array(n);
    ds.tstr = new Array(n);
    for (const k of keys) ds[k] = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const o = uniq[i];
      ds.tmin[i] = o.t; ds.tstr[i] = fmtMin(o.t);
      for (const k of keys) ds[k][i] = o[k];
    }
    // ไม่มีกระแสขณะวัด -> ใช้ค่าเฉลี่ยแทน
    for (let i = 0; i < n; i++) {
      if (!isFinite(ds.i1inst[i])) ds.i1inst[i] = ds.i1avg[i];
      if (!isFinite(ds.i3inst[i])) ds.i3inst[i] = ds.i3avg[i];
    }
    // ความยาวช่วง (นาที) = ค่ามัธยฐานของผลต่างเวลา
    const diffs = [];
    for (let i = 1; i < n; i++) diffs.push(ds.tmin[i] - ds.tmin[i - 1]);
    diffs.sort((a, b) => a - b);
    ds.intervalMin = diffs.length ? (diffs[diffs.length >> 1] || 15) : 15;
    // วันที่ของแต่ละแถว นับตาม "เวลาเริ่มช่วง" (แถว 00:00 = ช่วงสุดท้ายของวันก่อนหน้า) ; x = นาทีนับจากต้นวัน ถึงปลายช่วง
    ds.dayKey = new Array(n);
    ds.xmin = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const start = ds.tmin[i] - ds.intervalMin;
      const dayStart = Math.floor(start / 1440) * 1440;
      ds.dayKey[i] = fmtDay(dayStart);
      ds.xmin[i] = ds.tmin[i] - dayStart;
    }
    ds.dayKeys = [...new Set(ds.dayKey)];
    prepare(ds, opts.est);
    return ds;
  }

  // มุม lag ของ element จาก "ขนาด PF เฉลี่ย" + ควอดแรนต์ของมุมที่รายงาน (เหมือนสูตร L1-P / L1-Q ของ notebook)
  //   cos θ มีเครื่องหมายลบเมื่อมุมอยู่ 90–270 ; sin θ เป็นบวกเมื่อมุมอยู่ 0–180
  function lagFromPF(pf, ang) {
    const p = Math.min(1, Math.abs(pf));
    const cs = (ang >= 90 && ang <= 270) ? -1 : 1;
    const ss = (ang >= 0 && ang <= 180) ? 1 : -1;
    return norm360(Math.atan2(ss * Math.sqrt(1 - p * p), cs * p) / RAD);
  }

  // "ไม่มีค่า PF" = ช่องว่าง (หรืออ่านเป็นตัวเลขไม่ได้) เท่านั้น ; ถ้ามีตัวเลขอยู่ถือว่ามีค่าและใช้เสมอ (รวม 0) —
  // ค่านอกช่วงถูกตัดเข้า 0–1 ใน lagFromPF (PF เฉลี่ยไม่มีเครื่องหมาย จึงใช้ขนาดของค่าที่ติดลบ)
  const pfUsable = pf => isFinite(pf);

  // มุมเวกเตอร์ (CCW) ของ U1, U3, Ir, Ib ในกรอบเดียวกัน
  //   lag1/lag3 = มุม lag ของ element ที่ "ใช้คำนวณ P/Q"
  //   est = 'pfavg' (ค่าเริ่มต้นเมื่อไฟล์มี PF1_avg/PF3_avg) : ขนาดมาจาก PF*_avg, ควอดแรนต์ (เครื่องหมาย P/Q) มาจากมุมที่รายงาน
  //         (มุมเป็นค่าขณะวัด จึงใช้บอกแค่ควอดแรนต์) = สูตร P_old ของ notebook ; แถวที่ PF ไม่มีค่า -> ใช้ lag = มุม (PF = cos มุม)
  //   est = 'angle' : lag = Angle_L1 / Angle_L3 ตรง ๆ
  //   i1d/i3d (display) = ทิศกระแสตามมุมที่วัดจริงเสมอ ใช้วาด vector ; i1ang/i3ang = ทิศที่สอดคล้องกับ lag ที่ใช้คำนวณ
  function prepare(ds, est) {
    const n = ds.n;
    ds.est = (est === 'angle' || !ds.hasPFavg) ? 'angle' : 'pfavg';
    ds.lag1 = new Float64Array(n); ds.lag3 = new Float64Array(n);
    ds.src1 = new Uint8Array(n); ds.src3 = new Uint8Array(n);        // 1 = lag มาจาก PF_avg , 0 = มาจากมุม
    ds.v1ang = new Float64Array(n); ds.v3ang = new Float64Array(n);
    ds.i1ang = new Float64Array(n); ds.i3ang = new Float64Array(n);
    ds.i1dang = new Float64Array(n); ds.i3dang = new Float64Array(n);
    ds.fb1 = 0; ds.fb3 = 0;                                          // จำนวนแถวที่ต้องถอยไปใช้มุมเพราะไม่มี PF
    for (let i = 0; i < n; i++) {
      const u12 = ds.hasU12 && isFinite(ds.u12[i]) ? ds.u12[i] : 360;      // 360 = U1 อยู่ที่ 0° (อ้างอิง U2)
      ds.v1ang[i] = vecang(u12);
      ds.v3ang[i] = norm360(ds.v1ang[i] + vecang(ds.u13[i]));
      const use1 = ds.est === 'pfavg' && pfUsable(ds.pf1avg[i]);
      const use3 = ds.est === 'pfavg' && pfUsable(ds.pf3avg[i]);
      if (ds.est === 'pfavg') { if (!use1) ds.fb1++; if (!use3) ds.fb3++; }
      ds.lag1[i] = use1 ? lagFromPF(ds.pf1avg[i], ds.a1[i]) : norm360(ds.a1[i]);
      ds.lag3[i] = use3 ? lagFromPF(ds.pf3avg[i], ds.a3[i]) : norm360(ds.a3[i]);
      ds.src1[i] = use1 ? 1 : 0; ds.src3[i] = use3 ? 1 : 0;
      ds.i1ang[i] = norm360(ds.v1ang[i] - ds.lag1[i]);                       // I ล้าหลัง V ของ element ด้วย lag
      ds.i3ang[i] = norm360(ds.v3ang[i] - ds.lag3[i]);
      ds.i1dang[i] = norm360(ds.v1ang[i] - ds.a1[i]);
      ds.i3dang[i] = norm360(ds.v3ang[i] - ds.a3[i]);
    }
    return ds;
  }

  // ตรวจความสอดคล้องของคอลัมน์ (บนแถวที่ cls เป็น OK และมีกระแส) :
  //  - sep.angle / sep.pf : มุมห่าง R−B ของโหลด (มัธยฐาน) จาก Angle_L* และจาก PF*_avg — โหลดสมดุลต้องได้ ≈ 60° (ไม่ขึ้นกับ VT/CT)
  //  - mismatch1/3        : สัดส่วนแถวที่ lag จาก PF ต่างจาก Angle เกิน 10° ของ element R / B
  //  - maeAngle / maePF   : ความคลาดเคลื่อนของ PF รวมที่คำนวณ เทียบ PF_avg (PF รวมของมิเตอร์) ถ้ามีคอลัมน์
  function estimatorCheck(ds, cls) {
    if (!ds.hasPFavg) return null;
    const sepA = [], sepP = [];
    let n = 0, m1 = 0, m3 = 0, nT = 0, eA = 0, eP = 0;
    for (let i = 0; i < ds.n; i++) {
      if (cls[i] !== CLASS.OK || !(ds.i1avg[i] > 0.05) || !(ds.i3avg[i] > 0.05) || !isFinite(ds.pf1avg[i]) || !isFinite(ds.pf3avg[i])) continue;
      const l1 = lagFromPF(ds.pf1avg[i], ds.a1[i]), l3 = lagFromPF(ds.pf3avg[i], ds.a3[i]);
      sepA.push(wrap180(ds.a1[i] - ds.a3[i])); sepP.push(wrap180(l1 - l3));
      if (Math.abs(wrap180(l1 - ds.a1[i])) > 10) m1++;
      if (Math.abs(wrap180(l3 - ds.a3[i])) > 10) m3++;
      n++;
      if (ds.hasPFtot && isFinite(ds.pfavg[i])) {
        const S1 = ds.v1[i] * ds.i1avg[i], S3 = ds.v3[i] * ds.i3avg[i];
        for (const [k, a1, a3] of [['A', ds.a1[i], ds.a3[i]], ['P', l1, l3]]) {
          const P = S1 * Math.cos(a1 * RAD) + S3 * Math.cos(a3 * RAD), Q = S1 * Math.sin(a1 * RAD) + S3 * Math.sin(a3 * RAD), S = Math.hypot(P, Q);
          const e = Math.abs((S ? Math.abs(P) / S : 0) - ds.pfavg[i]);
          if (k === 'A') eA += e; else eP += e;
        }
        nT++;
      }
    }
    if (!n) return null;
    const med = a => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
    return { n, sep: { angle: med(sepA), pf: med(sepP) }, mismatch1: m1 / n, mismatch3: m3 / n,
             maeAngle: nT ? eA / nT : null, maePF: nT ? eP / nT : null };
  }

  // เทียบ "PF ที่คำนวณจากมุม" (cos Angle_L*, หน่วยเรเดียนผ่าน RAD) กับ "PF ที่มิเตอร์รายงาน" บนแถวที่ include(i) เป็นจริง
  //   R : PF1 (มีเครื่องหมาย) vs cos(Angle_L1)   B : PF3 vs cos(Angle_L3)
  //   T : PF_avg (PF รวมของมิเตอร์) vs |P|/√(P²+Q²) ที่รวมสอง element จากมุม (S = เวกเตอร์)
  // คืน {n, R, B, T} ; แต่ละอันเป็น {n, rep, ang, bias(=ang−rep), mae, corr} หรือ null ถ้าไม่มีคอลัมน์/ไม่มีแถว
  function pfCompare(ds, include) {
    const mk = () => ({ n: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, ae: 0, se: 0 });
    const A = { R: mk(), B: mk(), T: mk() };
    const add = (a, x, y) => { a.n++; a.sx += x; a.sy += y; a.sxx += x * x; a.syy += y * y; a.sxy += x * y; a.ae += Math.abs(x - y); a.se += x - y; };
    const fin = a => {
      if (!a.n) return null;
      const mx = a.sx / a.n, my = a.sy / a.n, vx = a.sxx / a.n - mx * mx, vy = a.syy / a.n - my * my;
      const c = (a.sxy / a.n - mx * my) / Math.sqrt(vx * vy);
      return { n: a.n, rep: my, ang: mx, bias: a.se / a.n, mae: a.ae / a.n, corr: isFinite(c) ? c : null };
    };
    let n = 0;
    for (let i = 0; i < ds.n; i++) {
      if (!(ds.v1[i] > 0 && ds.v3[i] > 0 && ds.i1avg[i] > 0.05 && ds.i3avg[i] > 0.05) || (include && !include(i))) continue;
      n++;
      const c1 = Math.cos(ds.a1[i] * RAD), c3 = Math.cos(ds.a3[i] * RAD);
      if (ds.hasPF && isFinite(ds.pf1[i]) && isFinite(ds.pf3[i])) { add(A.R, c1, ds.pf1[i]); add(A.B, c3, ds.pf3[i]); }
      if (ds.hasPFtot && isFinite(ds.pfavg[i])) {
        const S1 = ds.v1[i] * ds.i1avg[i], S3 = ds.v3[i] * ds.i3avg[i];
        const P = S1 * c1 + S3 * c3, Q = S1 * Math.sin(ds.a1[i] * RAD) + S3 * Math.sin(ds.a3[i] * RAD), S = Math.hypot(P, Q);
        add(A.T, S ? Math.abs(P) / S : 0, ds.pfavg[i]);
      }
    }
    return { n, R: fin(A.R), B: fin(A.B), T: fin(A.T) };
  }

  // PF แต่ละเฟส (element R, B) เฉลี่ย 3 ช่วง : ก่อนพัง (i < startIdx) / หลังพัง ดิบ / หลังพัง แก้แรงดันแล้ว
  //   PF ต่อแถว = P/S ของ element = cos(lag) (มีเครื่องหมาย) ; นับเฉพาะแถวที่มีแรงดันและกระแสทั้งสองฝั่ง
  //   s = ผลรวม PF รายแถว (เฉลี่ยรายแถว = s/n) ; P, S = ผลรวมกำลัง/ความปรากฏ (ถ่วงน้ำหนัก = P/S) ; h[ชั่วโมง] = ค่ารวมรายชั่วโมง (ชั่วโมงของเวลาปลายช่วง)
  //   rec/cor = ผลของ recordedSources / correctedSources (แถวที่ไม่ถูกแก้ cor[i] === rec[i])
  //   include(i) (ไม่บังคับ) = นับเฉพาะแถวที่คืนค่าจริง เช่น dayFilter(ds, 'wd'|'hol') ; ไม่ใส่ = ทุกแถว
  //   days = จำนวนวัน (ตาม ds.dayKey) ที่มีแถวถูกนับในช่วงนั้น
  //   v1/v3 = ผลรวมแรงดัน U1/U3 (ช่วง fix ใช้ค่าที่แก้แล้ว) ; first/last = ดัชนีแถวแรก/สุดท้ายที่ถูกนับ
  //   cfg (ไม่บังคับ) = สมมติฐานการต่อสาย (รูปแบบเดียวกับ PRESETS) ใช้กับ **ทุกช่วงและทุกแถว** เหมือนภาพ 1.2 ; ไม่ใส่ = PRESETS.orig (ตามที่บันทึก)
  function pfByPhase(ds, rec, cor, startIdx, include, cfg) {
    cfg = cfg || PRESETS.orig;
    const mk = () => ({ n: 0, days: new Set(), v1: 0, v3: 0, first: -1, last: -1, R: { s: 0, P: 0, S: 0 }, B: { s: 0, P: 0, S: 0 }, rep: { R: 0, B: 0, n: 0 },
                        h: Array.from({ length: 24 }, () => ({ n: 0, R: 0, B: 0 })) });
    const sets = { pre: mk(), raw: mk(), fix: mk() };
    const add = (o, i, p, d) => {
      o.n++; o.days.add(ds.dayKey[i]);
      o.v1 += d.v1m; o.v3 += d.v3m; if (o.first < 0) o.first = i; o.last = i;
      o.R.s += p.R.pf; o.R.P += p.R.P; o.R.S += p.R.S; o.B.s += p.B.pf; o.B.P += p.B.P; o.B.S += p.B.S;
      if (isFinite(ds.pf1avg[i]) && isFinite(ds.pf3avg[i])) { o.rep.R += ds.pf1avg[i]; o.rep.B += ds.pf3avg[i]; o.rep.n++; }
      const H = o.h[parseInt(ds.tstr[i].slice(11, 13), 10)];
      H.n++; H.R += p.R.pf; H.B += p.B.pf;
    };
    for (let i = 0; i < ds.n; i++) {
      const d = rec[i];
      if (!(d.v1m > 0 && d.v3m > 0 && d.i1m > 0 && d.i3m > 0) || (include && !include(i))) continue;
      const p = computeRecord(d, cfg, 1);
      if (i < startIdx) add(sets.pre, i, p, d);
      else { add(sets.raw, i, p, d); add(sets.fix, i, cor[i] === d ? p : computeRecord(cor[i], cfg, 1), cor[i]); }
    }
    for (const k of Object.keys(sets)) sets[k].days = sets[k].days.size;
    return Object.assign({ startIdx }, sets);
  }

  // ภาพรวมกำลังรายวัน : P/Q ของ [R, B, รวม] ต่อวัน ; stat = 'mean' (kW เฉลี่ย) | 'max' (สูงสุดของช่วง 15 นาที) | 'energy' (kWh/kVARh ต่อวัน)
  //   fix = null เมื่อทุกแถวของวันนั้นมีค่าหลังแก้เท่ากับค่าที่บันทึก
  const powerOf = r => ({ P: [r.R.P, r.B.P, r.P_tot], Q: [r.R.Q, r.B.Q, r.Q_tot] });
  const powerDiffers = (a, b) => [a.R.P - b.R.P, a.R.Q - b.R.Q, a.B.P - b.B.P, a.B.Q - b.B.Q].some(v => Math.abs(v) > 1e-9);
  function powerDaily(ds, recP, corP, stat) {
    const days = new Map();
    const mk = () => ({ P: [0, 0, 0], Q: [0, 0, 0] });
    const add = (acc, r, first) => {
      const v = powerOf(r);
      for (const k of ['P', 'Q']) v[k].forEach((x, j) => { acc[k][j] = stat === 'max' ? (first ? x : Math.max(acc[k][j], x)) : acc[k][j] + x; });
    };
    for (let i = 0; i < ds.n; i++) {
      let o = days.get(ds.dayKey[i]);
      if (!o) { o = { key: ds.dayKey[i], n: 0, changed: false, raw: mk(), fix: mk() }; days.set(o.key, o); }
      add(o.raw, recP[i], !o.n); add(o.fix, corP[i], !o.n);
      o.n++; o.changed = o.changed || powerDiffers(recP[i], corP[i]);
    }
    const hours = ds.intervalMin / 60;
    const fin = (acc, n) => { const f = stat === 'max' ? 1 : stat === 'energy' ? hours : 1 / n; return { P: acc.P.map(v => v * f), Q: acc.Q.map(v => v * f) }; };
    return [...days.values()].map(o => ({ key: o.key, n: o.n, raw: fin(o.raw, o.n), fix: o.changed ? fin(o.fix, o.n) : null }));
  }

  // PF รายแถว (15 นาที) ของ element R/B ; กติกาการนับเหมือน pfDaily ; fix = null สำหรับแถวก่อนจุดพัง
  function pfRows(ds, rec, cor, startIdx, include, cfg) {
    cfg = cfg || PRESETS.orig;
    const out = [];
    for (let i = 0; i < ds.n; i++) {
      const d = rec[i];
      if (!(d.v1m > 0 && d.v3m > 0 && d.i1m > 0 && d.i3m > 0) || (include && !include(i))) continue;
      const p = computeRecord(d, cfg, 1), f = i < startIdx ? null : (cor[i] === d ? p : computeRecord(cor[i], cfg, 1));
      out.push({ i, raw: { R: p.R.pf, B: p.B.pf }, fix: f && { R: f.R.pf, B: f.B.pf } });
    }
    return out;
  }

  // PF รายวันของ element R/B แบบถ่วงน้ำหนัก ΣP/ΣS (rawMean/fixMean = เฉลี่ยรายแถว) (แถวที่แรงดันหรือกระแสเป็น 0 ไม่นับ ; วันที่ไม่มีแถวนับจะไม่อยู่ในผลลัพธ์)
  //   raw = ค่าที่บันทึกของทุกแถวในวันนั้น ; fix = เฉพาะวันที่มีแถวหลังจุดพัง (i >= startIdx) ใช้ค่าที่แก้แล้วกับแถวหลังจุดพัง ไม่งั้นเป็น null
  function pfDaily(ds, rec, cor, startIdx, include, cfg) {
    cfg = cfg || PRESETS.orig;
    const mk = () => ({ RP: 0, RS: 0, BP: 0, BS: 0, n: 0, Rs: 0, Bs: 0 });
    const add = (a, p) => { a.RP += p.R.P; a.RS += p.R.S; a.BP += p.B.P; a.BS += p.B.S; a.n++; a.Rs += p.R.pf; a.Bs += p.B.pf; };
    const days = new Map();
    for (let i = 0; i < ds.n; i++) {
      const d = rec[i];
      if (!(d.v1m > 0 && d.v3m > 0 && d.i1m > 0 && d.i3m > 0) || (include && !include(i))) continue;
      let o = days.get(ds.dayKey[i]);
      if (!o) { o = { key: ds.dayKey[i], n: 0, post: false, raw: mk(), fix: mk() }; days.set(o.key, o); }
      const p = computeRecord(d, cfg, 1);
      o.n++; add(o.raw, p);
      if (i >= startIdx) { o.post = true; add(o.fix, cor[i] === d ? p : computeRecord(cor[i], cfg, 1)); } else add(o.fix, p);
    }
    const pf = a => ({ R: a.RS ? a.RP / a.RS : NaN, B: a.BS ? a.BP / a.BS : NaN });
    const mean = a => ({ R: a.n ? a.Rs / a.n : NaN, B: a.n ? a.Bs / a.n : NaN });
    return [...days.values()].map(o => ({ key: o.key, n: o.n, raw: pf(o.raw), rawMean: mean(o.raw), fix: o.post ? pf(o.fix) : null, fixMean: o.post ? mean(o.fix) : null }));
  }

  // pfByPhase ด้วยสูตร lag ที่กำหนด (est = 'pfavg' | 'angle') โดยไม่แตะ ds ; ใช้วาดกราฟทั้งสองสูตรพร้อมกัน
  //   mask/corr/healthy = ผลของ fixMask / ค่าตั้งการแก้ / healthyStats ที่หน้าเว็บใช้อยู่ (การจัดกลุ่มแถวไม่ขึ้นกับสูตร lag)
  //   ds ไม่มี PF_avg -> prepare บังคับเป็น 'angle' (ผลสองสูตรจึงเท่ากัน)
  function pfByPhaseEst(ds, est, iMode, mask, corr, healthy, startIdx, include, cfg) {
    const s = pfSourcesEst(ds, est, iMode, mask, corr, healthy);
    return pfByPhase(s.ds, s.rec, s.cor, startIdx, include, cfg);
  }
  function pfSourcesEst(ds, est, iMode, mask, corr, healthy) {
    const sh = Object.create(ds);              // สำเนาตื้น : prepare เขียน lag/มุมใหม่ลง sh เท่านั้น
    prepare(sh, est);
    const rec = recordedSources(sh, iMode);
    return { ds: sh, rec, cor: correctedSources(rec, mask, corr, healthy) };
  }

  // ------------------------------------------------------------------ วันธรรมดา / วันหยุด
  // วันหยุด = เสาร์–อาทิตย์ + วันในรายการ OFF Peak ตลอดวัน (สำเนาของ CodeMEA/HESStorge_changeformat/offpeak_holidays.txt ;
  //   เว็บเป็น static อ่านไฟล์ไม่ได้ จึงฝังไว้ที่นี่ — tests/web.test.cjs ตรวจว่าตรงกับไฟล์ txt) ; รูปแบบ 'ปี': 'MM-dd MM-dd …'
  const HOLIDAY_SRC = {
    2021: '01-01 02-12 02-26 04-06 04-12 04-13 04-14 04-15 05-01 05-04 05-26 06-03 07-24 07-25 07-28 08-12 09-24 10-13 10-23 12-05 12-10 12-31',
    2022: '01-01 02-16 04-06 04-13 04-14 04-15 05-01 05-04 05-15 06-03 07-13 07-14 07-15 07-28 07-29 08-12 10-13 10-14 10-23 12-05 12-10 12-30 12-31',
    2023: '01-01 03-06 04-06 04-13 04-14 04-15 05-01 05-04 06-03 07-28 08-01 08-02 08-12 10-13 10-23 12-05 12-10 12-31',
    2024: '01-01 02-24 04-06 04-13 04-14 04-15 05-01 05-04 05-22 06-03 07-20 07-21 07-28 08-12 10-13 10-23 12-05 12-10 12-31',
    2025: '01-01 02-12 04-06 04-13 04-14 04-15 05-01 05-04 05-11 06-03 07-10 07-11 07-28 08-12 10-13 10-23 12-05 12-10 12-31',
    2026: '01-01 03-03 04-06 04-13 04-14 04-15 05-01 05-04 05-31 06-03 07-28 07-29 07-30 08-12 10-13 10-23 12-05 12-10 12-31',
  };
  const HOLIDAYS = new Set();
  for (const y of Object.keys(HOLIDAY_SRC)) for (const md of HOLIDAY_SRC[y].split(' ')) HOLIDAYS.add(y + '-' + md);
  const HOLIDAY_YEARS = Object.keys(HOLIDAY_SRC).map(Number);
  const weekdayOf = dayKey => new Date(dayKey + 'T00:00:00Z').getUTCDay();   // 0 = อาทิตย์ … 6 = เสาร์
  const isHoliday = dayKey => { const w = weekdayOf(dayKey); return w === 0 || w === 6 || HOLIDAYS.has(dayKey); };
  // ปีในข้อมูลที่ไม่มีรายการวันหยุดนักขัตฤกษ์ (วันเหล่านั้นจะรู้เฉพาะเสาร์–อาทิตย์)
  const uncoveredHolidayYears = ds => [...new Set(ds.dayKeys.map(k => +k.slice(0, 4)))].filter(y => !HOLIDAY_YEARS.includes(y));
  // mode : 'all' -> undefined (ไม่กรอง) ; 'wd' -> เฉพาะวันธรรมดา ; 'hol' -> เฉพาะวันหยุด ; นับตามวันของ "เวลาเริ่มช่วง" (ds.dayKey)
  function dayFilter(ds, mode) {
    if (mode !== 'wd' && mode !== 'hol') return undefined;
    const want = mode === 'hol', cache = new Map();
    return i => {
      const k = ds.dayKey[i];
      let h = cache.get(k);
      if (h === undefined) { h = isHoliday(k); cache.set(k, h); }
      return h === want;
    };
  }

  // ดึง K จากสูตรของ PQCAL_EX เช่น "=C2*E2*J2*P2/1000*1000.0" ; formulas = {ชื่อคอลัมน์: ข้อความสูตร}
  function detectK(formulas) {
    if (!formulas) return { K: null };
    const found = {};
    for (const name of ['P1_old', 'P3_old', 'Q1_old', 'Q3_old']) {
      const f = formulas[name];
      if (typeof f !== 'string') continue;
      const m = f.match(/\/\s*1000\s*\*\s*([0-9.]+(?:[eE][+-]?\d+)?)\s*$/);
      if (m) found[name] = parseFloat(m[1]);
    }
    const vals = Object.values(found);
    if (!vals.length) return { K: null };
    const same = vals.every(v => v === vals[0]);
    return { K: vals[0], warn: same ? null : 'ค่า K ในสูตรไม่ตรงกัน ' + JSON.stringify(found) };
  }

  // ------------------------------------------------------------------ จัดกลุ่มแถว
  const CLASS = { OK: 0, YOPEN: 1, OTHER: 2, OUTAGE: 3 };
  const CLASS_NAME = ['ปกติ', 'Y-open (U1–U3 ≈ 180°)', 'ผิดปกติอื่น', 'ไม่มีแรงดัน'];
  const DEFAULT_CORR = {
    auto: true,          // แก้อัตโนมัติสำหรับแถว yopen
    phi: 60,             // มุม Vby นำ Vry เมื่อปกติ (deg)
    tolOk: 10,           // ยอมรับ |U1–U3 − phi| ≤ tolOk เป็นปกติ
    yCenter: 180,        // มุม U1–U3 เมื่อ Y ขาด
    tolY: 20,            // ยอมรับ ± tolY
    magMode: 'vrb',      // 'vrb' = |Vrb|/(2 sin(phi/2)) ; 'healthy' = ค่าเฉลี่ย V1/V3 ช่วงปกติ
    manual: [],          // [{fromMin, toMin, action:'fix'|'nofix'}]
  };

  function classify(ds, p) {
    p = Object.assign({}, DEFAULT_CORR, p || {});
    const cls = new Uint8Array(ds.n);
    for (let i = 0; i < ds.n; i++) {
      if (!(ds.v1[i] > 0 && ds.v3[i] > 0)) { cls[i] = CLASS.OUTAGE; continue; }
      const sep = ds.v3ang[i] - ds.v1ang[i];
      if (Math.abs(wrap180(sep - p.phi)) <= p.tolOk) cls[i] = CLASS.OK;
      else if (Math.abs(wrap180(sep - p.yCenter)) <= p.tolY) cls[i] = CLASS.YOPEN;
      else cls[i] = CLASS.OTHER;
    }
    return cls;
  }

  // ค่าเฉลี่ยแรงดัน และมุม U1–U3 ของแถวปกติ (ใช้แนะนำค่า phi และเป็นขนาดอ้างอิง)
  function healthyStats(ds, cls) {
    let s1 = 0, s3 = 0, n = 0; const seps = [];
    for (let i = 0; i < ds.n; i++) if (cls[i] === CLASS.OK) {
      s1 += ds.v1[i]; s3 += ds.v3[i]; n++;
      seps.push(norm360(ds.v3ang[i] - ds.v1ang[i]));
    }
    seps.sort((a, b) => a - b);
    return { n, v1: n ? s1 / n : NaN, v3: n ? s3 / n : NaN, sep: n ? seps[seps.length >> 1] : NaN };
  }

  // แถวไหนถูกแก้ (1) หรือไม่ (0) : ช่วงที่กำหนดเอง (อันหลังชนะ) > อัตโนมัติ
  function fixMask(ds, cls, p) {
    p = Object.assign({}, DEFAULT_CORR, p || {});
    const mask = new Uint8Array(ds.n);
    const manual = p.manual || [];
    for (let i = 0; i < ds.n; i++) {
      if (!(ds.v1[i] > 0 && ds.v3[i] > 0)) continue;
      let m = null;
      for (const r of manual) if (ds.tmin[i] >= r.fromMin && ds.tmin[i] <= r.toMin) m = r.action;
      mask[i] = m === 'fix' ? 1 : m === 'nofix' ? 0 : (p.auto && cls[i] === CLASS.YOPEN ? 1 : 0);
    }
    return mask;
  }

  // แก้แรงดัน: สร้าง Vry, Vby จริงจาก Vrb = U1' − U3' (U1', U3' = ค่าที่มิเตอร์วัดตอนจุดร่วมลอย)
  //   Vby = Vry ∠ phi  ->  Vrb = Vry − Vby  =  |V|·2|sin(phi/2)| ∠ (arg Vry + phi/2 − 90 [+180 ถ้า phi<0])
  function fixVoltage(v1m, v1a, v3m, v3a, p, healthy) {
    const x = v1m * Math.cos(v1a * RAD) - v3m * Math.cos(v3a * RAD);
    const y = v1m * Math.sin(v1a * RAD) - v3m * Math.sin(v3a * RAD);
    const r = Math.hypot(x, y);
    const argVrb = Math.atan2(y, x) / RAD;
    // 1 − e^{jφ} = 2 sin(φ/2) · e^{j(φ/2 − 90°)} ; ถ้า φ < 0 (ลำดับเฟส R-B-Y) sin เป็นลบ -> พลิกมุม 180° แล้วใช้ขนาดบวก
    let theta = argVrb + 90 - p.phi / 2;
    let k = 2 * Math.sin(p.phi * RAD / 2);
    if (k < 0) { k = -k; theta += 180; }
    theta = norm360(theta);
    let m1 = r / k, m3 = r / k;
    if (p.magMode === 'healthy' && healthy && isFinite(healthy.v1) && isFinite(healthy.v3)) { m1 = healthy.v1; m3 = healthy.v3; }
    return { v1m: m1, v1a: theta, v3m: m3, v3a: norm360(theta + p.phi), vrb: r, argVrb };
  }

  // ------------------------------------------------------------------ แหล่งข้อมูลของแต่ละแถว (V, I เป็นขนาด+มุม)
  function recordedSources(ds, iMode) {
    const inst = iMode === 'inst';
    const out = new Array(ds.n);
    for (let i = 0; i < ds.n; i++) {
      out[i] = { v1m: ds.v1[i], v1a: ds.v1ang[i], v3m: ds.v3[i], v3a: ds.v3ang[i],
                 i1m: inst ? ds.i1inst[i] : ds.i1avg[i], i1a: ds.i1ang[i],
                 i3m: inst ? ds.i3inst[i] : ds.i3avg[i], i3a: ds.i3ang[i], i1d: ds.i1dang[i], i3d: ds.i3dang[i], fixed: 0 };
    }
    return out;
  }
  function correctedSources(rec, mask, p, healthy) {
    p = Object.assign({}, DEFAULT_CORR, p || {});
    return rec.map((d, i) => {
      if (!mask[i]) return d;
      const f = fixVoltage(d.v1m, d.v1a, d.v3m, d.v3a, p, healthy);
      return Object.assign({}, d, { v1m: f.v1m, v1a: f.v1a, v3m: f.v3m, v3a: f.v3a, fixed: 1 });
    });
  }

  // ------------------------------------------------------------------ กำลังไฟฟ้า
  function pick(d, key) {
    if (key === 'V1') return { m: d.v1m, a: d.v1a, d: d.v1a };
    if (key === 'V3') return { m: d.v3m, a: d.v3a, d: d.v3a };
    if (key === 'I1') return { m: d.i1m, a: d.i1a, d: d.i1d };      // d = ทิศตามมุมที่วัด (ใช้วาด), a = ทิศตาม lag ที่ใช้คำนวณ
    return { m: d.i3m, a: d.i3a, d: d.i3d };
  }
  // comb = K/1000 -> V·I (โวลต์·แอมป์ทุติยภูมิ) กลายเป็น kW / kVAR
  function computeRole(d, vCfg, iCfg, comb) {
    const V = pick(d, vCfg.src), I = pick(d, iCfg.src);
    const Va = norm360(V.a + vCfg.off), Ia = norm360(I.a + iCfg.off), Iad = norm360(I.d + iCfg.off);
    const rad = norm360(Va - Ia) * RAD;                 // มุมที่ I ล้าหลัง V
    const S = V.m * I.m * comb;
    const P = S * Math.cos(rad), Q = S * Math.sin(rad);
    return { Vm: V.m, Va, Im: I.m, Ia, Iad, P, Q, S, pf: S ? P / S : 0 };
  }
  function computeRecord(d, cfg, comb) {
    const R = computeRole(d, cfg.vR, cfg.iR, comb), B = computeRole(d, cfg.vB, cfg.iB, comb);
    const P_tot = R.P + B.P, Q_tot = R.Q + B.Q;
    const S_tot = Math.hypot(P_tot, Q_tot);
    return { R, B, P_tot, Q_tot, S_tot, PF_tot: S_tot ? P_tot / S_tot : 0 };
  }
  const PRESETS = {
    orig:    { vR: { src: 'V1', off: 0 }, vB: { src: 'V3', off: 0 }, iR: { src: 'I1', off: 0 },   iB: { src: 'I3', off: 0 } },
    swap180: { vR: { src: 'V1', off: 0 }, vB: { src: 'V3', off: 0 }, iR: { src: 'I3', off: 180 }, iB: { src: 'I1', off: 0 } },
    swap0:   { vR: { src: 'V1', off: 0 }, vB: { src: 'V3', off: 0 }, iR: { src: 'I3', off: 0 },   iB: { src: 'I1', off: 0 } },
    invR:    { vR: { src: 'V1', off: 0 }, vB: { src: 'V3', off: 0 }, iR: { src: 'I1', off: 180 }, iB: { src: 'I3', off: 0 } },
    invB:    { vR: { src: 'V1', off: 0 }, vB: { src: 'V3', off: 0 }, iR: { src: 'I1', off: 0 },   iB: { src: 'I3', off: 180 } },
    swapV:   { vR: { src: 'V3', off: 0 }, vB: { src: 'V1', off: 0 }, iR: { src: 'I1', off: 0 },   iB: { src: 'I3', off: 0 } },
  };

  // ------------------------------------------------------------------ สรุปพลังงาน
  // recP/corP = ผล computeRecord ต่อแถว ; gran = 'month' | 'day' ; รวมตามวันของ "เวลาเริ่มช่วง"
  function newScenario() { return { kwhPos: 0, kwhNeg: 0, kvarhPos: 0, kvarhNeg: 0, pmax: -Infinity, qmax: -Infinity }; }
  function addInterval(s, rec, hours) {
    const p = rec.P_tot * hours, q = rec.Q_tot * hours;
    if (p >= 0) s.kwhPos += p; else s.kwhNeg -= p;
    if (q >= 0) s.kvarhPos += q; else s.kvarhNeg -= q;
    if (rec.P_tot > s.pmax) s.pmax = rec.P_tot;
    if (rec.Q_tot > s.qmax) s.qmax = rec.Q_tot;
  }
  function aggregate(ds, recP, corP, mask, gran) {
    const hours = ds.intervalMin / 60;
    const rows = new Map();
    const total = { key: 'รวม', n: 0, nFixed: 0, rec: newScenario(), cor: newScenario() };
    for (let i = 0; i < ds.n; i++) {
      const key = gran === 'month' ? ds.dayKey[i].slice(0, 7) : ds.dayKey[i];
      let a = rows.get(key);
      if (!a) { a = { key, n: 0, nFixed: 0, rec: newScenario(), cor: newScenario() }; rows.set(key, a); }
      for (const t of [a, total]) {
        t.n++; if (mask[i]) t.nFixed++;
        addInterval(t.rec, recP[i], hours); addInterval(t.cor, corP[i], hours);
      }
    }
    return { rows: [...rows.values()], total };
  }
  const netKwh = s => s.kwhPos - s.kwhNeg;
  const netKvarh = s => s.kvarhPos - s.kvarhNeg;

  // ------------------------------------------------------------------ ช่วงต่อเนื่องของ class (ข้ามแถว outage)
  function runs(ds, cls) {
    const out = [];
    let cur = null;
    for (let i = 0; i < ds.n; i++) {
      if (cls[i] === CLASS.OUTAGE) continue;
      if (!cur || cur.cls !== cls[i]) { cur = { cls: cls[i], start: i, end: i, n: 0 }; out.push(cur); }
      cur.end = i; cur.n++;
    }
    return out;
  }

  // ------------------------------------------------------------------ CSV
  const csvCell = v => {
    if (v == null) return '';
    if (typeof v === 'number') return isFinite(v) ? String(Math.round(v * 10000) / 10000) : '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  function toCsv(header, rows) {
    return '﻿' + [header.join(',')].concat(rows.map(r => r.map(csvCell).join(','))).join('\r\n') + '\r\n';
  }
  function intervalCsv(ds, cls, mask, recP, corP, cor) {
    const hours = ds.intervalMin / 60;
    const header = ['enddatetime', 'status', 'fixed', 'V1_rec', 'V3_rec', 'V1_new', 'angV1_new', 'V3_new', 'angV3_new', 'I1', 'I3',
      'P_R_rec', 'Q_R_rec', 'P_B_rec', 'Q_B_rec', 'P_rec_kW', 'Q_rec_kVAR', 'kWh_rec', 'kVARh_rec',
      'P_R_new', 'Q_R_new', 'P_B_new', 'Q_B_new', 'P_new_kW', 'Q_new_kVAR', 'kWh_new', 'kVARh_new'];
    const rows = [];
    for (let i = 0; i < ds.n; i++) {
      const r = recP[i], c = corP[i], s = cor[i];
      rows.push([ds.tstr[i], ['ok', 'yopen', 'other', 'outage'][cls[i]], mask[i], ds.v1[i], ds.v3[i], s.v1m, s.v1a, s.v3m, s.v3a,
        s.i1m, s.i3m, r.R.P, r.R.Q, r.B.P, r.B.Q, r.P_tot, r.Q_tot, r.P_tot * hours, r.Q_tot * hours,
        c.R.P, c.R.Q, c.B.P, c.B.Q, c.P_tot, c.Q_tot, c.P_tot * hours, c.Q_tot * hours]);
    }
    return toCsv(header, rows);
  }
  function summaryCsv(agg, gran) {
    const header = [gran === 'month' ? 'month' : 'day', 'rows', 'rows_fixed',
      'kWh_import_rec', 'kWh_export_rec', 'kWh_net_rec', 'kVARh_pos_rec', 'kVARh_neg_rec', 'kVARh_net_rec', 'kW_max_rec', 'kVAR_max_rec',
      'kWh_import_new', 'kWh_export_new', 'kWh_net_new', 'kVARh_pos_new', 'kVARh_neg_new', 'kVARh_net_new', 'kW_max_new', 'kVAR_max_new',
      'kWh_net_diff', 'kVARh_net_diff'];
    const line = a => [a.key, a.n, a.nFixed,
      a.rec.kwhPos, a.rec.kwhNeg, netKwh(a.rec), a.rec.kvarhPos, a.rec.kvarhNeg, netKvarh(a.rec), a.rec.pmax, a.rec.qmax,
      a.cor.kwhPos, a.cor.kwhNeg, netKwh(a.cor), a.cor.kvarhPos, a.cor.kvarhNeg, netKvarh(a.cor), a.cor.pmax, a.cor.qmax,
      netKwh(a.cor) - netKwh(a.rec), netKvarh(a.cor) - netKvarh(a.rec)];
    return toCsv(header, agg.rows.concat([agg.total]).map(line));
  }

  // ------------------------------------------------------------------ อื่น ๆ
  function niceCeiling(x) {
    if (!isFinite(x) || x <= 0) return 1;
    const e = Math.floor(Math.log10(x));
    for (const s of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
      const v = s * Math.pow(10, e);
      if (v >= x * (1 - 1e-9)) return Math.round(v * 1e10) / 1e10;
    }
    return Math.pow(10, e + 1);
  }

  // ปัดเป็นเลขกลมที่ "ใกล้ที่สุด" (ต่างจาก niceCeiling ที่ปัดขึ้น) : 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 × 10^n
  function niceRound(x) {
    if (!isFinite(x) || x <= 0) return 1;
    const e = Math.floor(Math.log10(x));
    let best = 1, bd = Infinity;
    for (const k of [e - 1, e, e + 1]) for (const st of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
      const v = st * Math.pow(10, k), dist = Math.abs(Math.log(v / x));
      if (dist < bd) { bd = dist; best = v; }
    }
    return Math.round(best * 1e10) / 1e10;
  }
  // เปอร์เซ็นไทล์ (q 0–1, ประมาณแบบ nearest-rank) ของ array ตัวเลข
  function percentile(arr, q) {
    const a = Array.from(arr).filter(isFinite).sort((x, y) => x - y);
    if (!a.length) return NaN;
    return a[Math.min(a.length - 1, Math.max(0, Math.ceil(q * a.length) - 1))];
  }
  // สเกลวงนอกของกระแส (A) ค่าเริ่มต้น : เปอร์เซ็นไทล์ที่ q ของ max(Ir, Ib) ทั้งโหมดเฉลี่ยและขณะวัด ปัดเป็นเลขกลม
  // (ไม่ใช้ค่าสูงสุดของไฟล์ เพราะกระแสพุ่งไม่กี่แถวจะทำให้ลูกศรส่วนใหญ่สั้นจนดูยาก)
  function autoCurrentScale(ds, q) {
    const m = new Float64Array(ds.n);
    for (let i = 0; i < ds.n; i++) m[i] = Math.max(ds.i1avg[i], ds.i3avg[i], ds.i1inst[i], ds.i3inst[i]);
    return niceRound(percentile(m, q == null ? 0.95 : q));
  }

  // รวม config ที่บันทึกไว้ (JSON) กับค่าเริ่มต้นอย่างปลอดภัย
  function sanitizeCorr(c) {
    const o = Object.assign({}, DEFAULT_CORR);
    if (!c || typeof c !== 'object') return o;
    for (const k of ['phi', 'tolOk', 'yCenter', 'tolY']) if (isFinite(+c[k])) o[k] = +c[k];
    if (typeof c.auto === 'boolean') o.auto = c.auto;
    if (c.magMode === 'vrb' || c.magMode === 'healthy') o.magMode = c.magMode;
    o.manual = Array.isArray(c.manual)
      ? c.manual.filter(r => r && isFinite(+r.fromMin) && isFinite(+r.toMin) && (r.action === 'fix' || r.action === 'nofix'))
          .map(r => ({ fromMin: +r.fromMin, toMin: +r.toMin, action: r.action }))
      : [];
    return o;
  }

  return {
    FIELDS, CLASS, CLASS_NAME, DEFAULT_CORR, PRESETS,
    norm360, wrap180, vecang, parseTime, fmtMin, fmtDay,
    mapColumns, findHeaderRow, buildDataset, prepare, lagFromPF, pfUsable, estimatorCheck, pfCompare, pfByPhase, pfByPhaseEst, pfDaily, pfSourcesEst, pfRows, powerDaily, powerOf, powerDiffers, detectK,
    HOLIDAYS, HOLIDAY_YEARS, isHoliday, dayFilter, uncoveredHolidayYears,
    classify, healthyStats, fixMask, fixVoltage, recordedSources, correctedSources,
    computeRole, computeRecord, aggregate, netKwh, netKvarh, runs,
    toCsv, intervalCsv, summaryCsv, niceCeiling, niceRound, percentile, autoCurrentScale, sanitizeCorr,
  };
});
