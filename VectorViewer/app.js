/* app.js — ส่วนติดต่อผู้ใช้ของ VectorViewer (ใช้ engine.js + xlsx-reader.js) */
(function () {
  'use strict';
  const E = VectorEngine, X = XlsxReader;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const fmt = (v, d = 1) => (isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '-');
  const norm360 = E.norm360;
  const CLASS_KEY = ['ok', 'yopen', 'other', 'outage'];

  const S = {
    raw: null, ds: null, cls: null, mask: null, healthy: null,
    rec: null, cor0: null, recP: null, corP: null,
    iMode: 'avg', est: 'pfavg', K: 1000, kSource: 'ค่าเริ่มต้น',
    preset: 'orig', cfg: clone(E.PRESETS.orig),
    corr: E.sanitizeCorr({ auto: false }),      // ไม่แก้ Y-open เอง : ผู้ใช้กดปุ่ม "แก้ Y-open" (มีป้ายเตือนเมื่อพบ Y-open ที่ยังไม่แก้)
    pfpStart: null, refFrom: '', refTo: '', trendEst: '', pfpDay: 'all', pfpWiring: false, pfp: null, vfull: 125, ifull: 3, ifullAuto: 3, dayRanges: [], idx: 0, meter: '',
  };

  // ============================================================ ข้อความสถานะ
  function setMsg(text, kind) {
    const m = $('msg');
    if (!text) { m.hidden = true; return; }
    m.hidden = false; m.textContent = text; m.className = 'msg' + (kind ? ' ' + kind : '');
  }

  // ============================================================ นำเข้าไฟล์
  async function handleFile(file) {
    setMsg('กำลังอ่าน ' + file.name + ' ...');
    await new Promise(r => setTimeout(r, 20));
    try {
      let rows, formulas = {};
      if (/\.xlsx$/i.test(file.name)) {
        const r = await X.readXlsx(await file.arrayBuffer());
        rows = r.rows; formulas = r.formulas;
      } else if (/\.(csv|txt)$/i.test(file.name)) {
        rows = X.parseCsv(await file.text());
      } else {
        throw new Error('รองรับเฉพาะไฟล์ .xlsx และ .csv');
      }
      const hi = E.findHeaderRow(rows);
      if (hi < 0 || !rows.length) throw new Error('ไม่พบหัวตารางในไฟล์');
      S.raw = { header: rows[hi], rows: rows.slice(hi + 1), formulas, name: file.name };
      S.meter = '';
      const kd = E.detectK(formulas);
      if (kd.K) { S.K = kd.K; S.kSource = 'อ่านจากสูตรในไฟล์ (P1_old)' + (kd.warn ? ' — ' + kd.warn : ''); }
      else { S.kSource = 'ไม่พบ K ในไฟล์ — ใช้ค่าที่กรอกไว้ (ค่าเริ่มต้น 1000)'; }
      $('kInput').value = S.K; $('kNote').textContent = S.kSource;
      loadDataset();
      setMsg('นำเข้าสำเร็จ: ' + file.name + ' (' + S.ds.n.toLocaleString() + ' แถว)', 'ok');
    } catch (e) {
      console.error(e);
      setMsg('นำเข้าไม่สำเร็จ: ' + e.message + (e.header ? '\nคอลัมน์ที่พบในไฟล์: ' + e.header.join(', ') : ''), 'error');
    }
  }

  function loadDataset() {
    S.ds = E.buildDataset(S.raw.header, S.raw.rows, { meter: S.meter, est: S.est });
    const ds = S.ds;
    S.meter = ds.meter; S.est = ds.est;
    $('estMode').value = ds.est; $('estMode').querySelector('option[value=pfavg]').disabled = !ds.hasPFavg;
    // เลือกมิเตอร์ (เมื่อไฟล์มีหลายตัว)
    $('meterField').hidden = ds.meters.length < 2;
    if (ds.meters.length > 1) {
      $('meterSel').innerHTML = ds.meters.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      $('meterSel').value = ds.meter;
    }
    // สเกลวงนอกของ vector diagram : แรงดัน = ค่าสูงสุดปัดขึ้นเป็นเลขกลม ; กระแส = เปอร์เซ็นไทล์ที่ 95 ปัดเป็นเลขกลม (ปรับเองได้)
    let vmax = 0;
    for (let i = 0; i < ds.n; i++) vmax = Math.max(vmax, ds.v1[i], ds.v3[i]);
    S.vfull = E.niceCeiling(vmax);
    S.ifullAuto = E.autoCurrentScale(ds, 0.95);
    if (!S.keepIScale) S.ifull = S.ifullAuto;
    S.keepIScale = false;
    $('iScale').value = S.ifull;
    updateScaleLabels();

    // ช่วงของแต่ละวัน
    S.dayRanges = ds.dayKeys.map(k => ({ key: k, start: -1, end: -1 }));
    const byKey = new Map(S.dayRanges.map(r => [r.key, r]));
    for (let i = 0; i < ds.n; i++) { const r = byKey.get(ds.dayKey[i]); if (r.start < 0) r.start = i; r.end = i; }

    $('slider').max = ds.n - 1; $('idxMax').textContent = ds.n - 1;
    $('daySlider').max = ds.dayKeys.length - 1; $('dayIdxMax').textContent = ds.dayKeys.length - 1; $('daySlider').value = 0;
    for (const id of ['daySelect', 'statFrom', 'statTo']) {
      $(id).innerHTML = ds.dayKeys.map(k => `<option value="${k}">${k}</option>`).join('');
    }
    $('statFrom').value = ds.dayKeys[0]; $('statTo').value = ds.dayKeys[ds.dayKeys.length - 1];
    $('manFrom').value = E.fmtMin(ds.tmin[0]).replace(' ', 'T');
    $('manTo').value = E.fmtMin(ds.tmin[ds.n - 1]).replace(' ', 'T');
    S.idx = Math.min(S.idx, ds.n - 1);
    $('slider').value = S.idx;

    S.refFrom = S.refTo = ''; S.trendEst = ''; pfChart.win = ovChart.win = null;
    for (const id of ['pfpRefFrom', 'pfpRefTo']) { $(id).value = ''; $(id).min = ds.dayKeys[0]; $(id).max = ds.dayKeys[ds.dayKeys.length - 1]; }

    $('emptyState').hidden = true; $('app').hidden = false;
    renderMapping();
    refreshSources();
  }

  // ============================================================ ลำดับการคำนวณ  sources -> correction -> power -> UI
  function stageSources() { S.rec = E.recordedSources(S.ds, S.iMode); }
  function stageCorrection() {
    S.cls = E.classify(S.ds, S.corr);
    S.healthy = E.healthyStats(S.ds, S.cls);
    S.mask = E.fixMask(S.ds, S.cls, S.corr);
    S.cor0 = E.correctedSources(S.rec, S.mask, S.corr, S.healthy);
  }
  function stagePower() {
    const comb = S.K / 1000;
    S.recP = S.rec.map(d => E.computeRecord(d, E.PRESETS.orig, comb));
    S.corP = S.cor0.map(d => E.computeRecord(d, S.cfg, comb));
  }
  function refreshSources() { if (!S.ds) return; stageSources(); stageCorrection(); stagePower(); renderAll(); }
  function refreshCorrection() { if (!S.ds) return; stageCorrection(); stagePower(); renderAll(); }
  function refreshPower() { if (!S.ds) return; stagePower(); renderAll(); }
  function renderAll() {
    renderCorrSummary(); buildTimelineBase(); render(S.idx); renderDayCharts(); buildPowerOverview(); renderPfCompare(); renderPfPhases(); renderEnergy(); drawEvChart();
  }

  // ============================================================ ตารางจับคู่คอลัมน์
  function renderMapping() {
    const ds = S.ds, hdr = S.raw.header, first = S.raw.rows[0] || [];
    let h = '<tr><th class="l">ความหมาย</th><th>จำเป็น</th><th class="l">คอลัมน์ในไฟล์</th><th class="l">ค่าตัวอย่าง (แถวแรก)</th></tr>';
    for (const f of E.FIELDS) {
      const ci = ds.map[f.key];
      const found = ci != null;
      const cls = found ? '' : (f.req ? 'neg' : '');
      h += `<tr><td class="l">${esc(f.th)}</td><td>${f.req ? 'จำเป็น' : 'ทางเลือก'}</td>` +
           `<td class="l ${cls}">${found ? esc(hdr[ci]) : (f.req ? '— ไม่พบ' : '— ไม่มี')}</td>` +
           `<td class="l">${found && first[ci] != null ? esc(first[ci]) : ''}</td></tr>`;
    }
    $('mapTable').innerHTML = h;
    $('fileTag').textContent = S.raw.name;
    const bits = [
      `${ds.n.toLocaleString()} แถว`, `${ds.tstr[0]} → ${ds.tstr[ds.n - 1]}`, `ช่วงละ ${ds.intervalMin} นาที`, `${ds.dayKeys.length} วัน`,
      ds.meter ? `มิเตอร์ ${ds.meter}` : '', ds.dropped ? `ตัดแถวไม่สมบูรณ์/ซ้ำ ${ds.dropped} แถว` : '',
      ds.hasInst ? 'มีกระแสขณะวัด (I1/I3)' : 'ไม่มี I1/I3 ขณะวัด → ใช้ค่าเฉลี่ยแทน',
      ds.hasU12 ? 'ใช้ AngleU1U2 กำหนด ∠U1 (360 = 0°)' : 'ไม่มี AngleU1U2 → ถือว่า U1 = 0°',
      ds.hasPFavg ? 'มี PF1_avg/PF3_avg' : 'ไม่มี PF1_avg/PF3_avg → ใช้มุมขณะวัดแทน',
    ].filter(Boolean);
    $('dsSummary').textContent = bits.join(' · ');
  }

  // ============================================================ การแก้ไข: สรุป + แถบเวลา
  function renderCorrSummary() {
    const ds = S.ds, cnt = [0, 0, 0, 0];
    let fixed = 0;
    for (let i = 0; i < ds.n; i++) { cnt[S.cls[i]]++; fixed += S.mask[i]; }
    const hs = S.healthy;
    const chk = E.estimatorCheck(S.ds, S.cls);
    const pc = v => (v * 100).toFixed(0) + '%';
    const fbNote = S.ds.est === 'pfavg' ? `สูตรที่ใช้: ขนาด PF จาก PF*_avg + ควอดแรนต์จากมุม ; แถวที่ไม่มี PF จึงใช้ cos(มุม) แทน: R ${S.ds.fb1.toLocaleString()} แถว, B ${S.ds.fb3.toLocaleString()} แถว. ` : 'สูตรที่ใช้: มุมขณะวัดตรง ๆ. ';
    $('estNote').textContent = fbNote + (chk
      ? `ตรวจคอลัมน์ (แถวปกติ ${chk.n.toLocaleString()}): มุมห่าง R−B ของโหลด (สมดุล ≈ 60°) จาก Angle = ${chk.sep.angle.toFixed(1)}° | จาก PF = ${chk.sep.pf.toFixed(1)}° ; แถวที่ lag จาก PF ต่างจาก Angle > 10°: R ${pc(chk.mismatch1)}, B ${pc(chk.mismatch3)}`
        + (chk.maeAngle != null ? ` ; PF รวมเทียบ PF_avg (MAE): Angle ${chk.maeAngle.toFixed(3)} | PF ${chk.maePF.toFixed(3)}` : '')
      : (S.ds.hasPFavg ? 'ไม่มีแถวพอให้ตรวจคอลัมน์' : 'ไม่มี PF1_avg/PF3_avg ในไฟล์ — ใช้มุมขณะวัด'));
    $('healthyHint').textContent = hs.n
      ? `แถวปกติ ${hs.n.toLocaleString()} แถว: V1 เฉลี่ย ${fmt(hs.v1)} V, V3 เฉลี่ย ${fmt(hs.v3)} V, ∠U1–U3 มัธยฐาน ${fmt(hs.sep)}°`
      : 'ไม่มีแถวปกติให้เป็นค่าอ้างอิง (ตรวจค่า ∠Vby ปกติ / ช่วง ±)';
    let t = `แถวปกติ ${cnt[0].toLocaleString()} · Y-open ${cnt[1].toLocaleString()} · ผิดปกติอื่น ${cnt[2].toLocaleString()} · ไม่มีแรงดัน ${cnt[3].toLocaleString()} · แก้แรงดันทั้งหมด ${fixed.toLocaleString()} แถว`;
    const runs = E.runs(ds, S.cls).filter(r => r.cls !== E.CLASS.OK || r.n > 0);
    const lines = runs.slice(0, 14).map(r =>
      `${E.CLASS_NAME[r.cls]}: ${ds.tstr[r.start]} → ${ds.tstr[r.end]} (${r.n.toLocaleString()} แถว)`);
    $('runsSummary').innerHTML = esc(t) + '<br>' + lines.map(esc).join('<br>') + (runs.length > 14 ? '<br>… (อีก ' + (runs.length - 14) + ' ช่วง)' : '');
    renderManualList();
    renderYopenFixState(cnt[E.CLASS.YOPEN], fixed);
  }
  // ปุ่ม "แก้ Y-open" + ป้ายเตือนเมื่อมีแถว Y-open ที่ยังไม่ได้แก้
  function renderYopenFixState(nYopen, nFixed) {
    const ds = S.ds; let pending = 0, first = -1, last = -1;
    const skipped = i => S.corr.manual.some(r => r.action === 'nofix' && ds.tmin[i] >= r.fromMin && ds.tmin[i] <= r.toMin);   // ผู้ใช้สั่ง "ไม่แก้" ช่วงนี้เอง ไม่ต้องเตือน
    for (let i = 0; i < ds.n; i++) if (S.cls[i] === E.CLASS.YOPEN && !S.mask[i] && !skipped(i)) { pending++; if (first < 0) first = i; last = i; }
    S.yopenPending = pending;
    const btn = $('fixYopenBtn'), on = S.corr.auto;
    btn.textContent = on ? 'ยกเลิกการแก้ Y-open' : (nYopen ? `แก้ Y-open (${nYopen.toLocaleString()} แถว)` : 'แก้ Y-open');
    btn.classList.toggle('primary', !on);
    btn.disabled = !on && !nYopen;
    const chk = $('fixYopenChk');
    chk.checked = on; chk.disabled = !on && !nYopen;
    $('fixYopenChkNote').textContent = on ? `(แก้อยู่ ${nFixed.toLocaleString()} แถว)` : (nYopen ? `(พบ ${nYopen.toLocaleString()} แถว ยังไม่ได้แก้)` : '(ไม่พบแถว Y-open)');
    $('fixYopenState').textContent = on
      ? `กำลังแก้แรงดัน ${nFixed.toLocaleString()} แถว (ภาพ 1.2 · สรุปพลังงาน · PF แต่ละเฟส ใช้ค่าที่แก้แล้ว)`
      : (nYopen ? `ยังไม่ได้แก้ — พบ Y-open ${nYopen.toLocaleString()} แถว` : 'ไม่พบแถว Y-open ที่ตรวจพบ');
    const warn = pending > 0 && !on;
    $('yopenWarn').hidden = !warn;
    const txt = `⚠ พบแถว Y-open ${pending.toLocaleString()} แถว (${ds.tstr[first]} → ${ds.tstr[last]}) ที่ยังไม่ได้แก้ — ค่า kW / kWh / PF ที่แสดงยังเป็นค่าที่มิเตอร์บันทึกเดิม กด "แก้ Y-open" เพื่อแก้แรงดัน (กดซ้ำเพื่อยกเลิกได้)`;
    if (warn) $('yopenWarnText').textContent = txt;
    const ep = $('energyPending'); ep.hidden = !warn;
    if (warn) ep.textContent = `ยังไม่ได้แก้ Y-open ${pending.toLocaleString()} แถว — คอลัมน์ "หลังแก้ไข" จึงยังไม่รวมการแก้แรงดัน (กดปุ่ม "แก้ Y-open")`;
  }
  function renderManualList() {
    $('manList').innerHTML = S.corr.manual.map((r, k) =>
      `<li><span>${E.fmtMin(r.fromMin)} → ${E.fmtMin(r.toMin)}</span><span class="chip ${r.action === 'fix' ? 'fixed' : 'yopen'}">${r.action === 'fix' ? 'แก้แรงดัน' : 'ไม่แก้'}</span><button class="small" data-del="${k}">ลบ</button></li>`
    ).join('');
  }

  const tlBase = document.createElement('canvas');
  function buildTimelineBase() {
    const cv = $('tlCanvas'), ds = S.ds;
    const w = Math.max(200, cv.clientWidth), h = 56, dpr = window.devicePixelRatio || 1;
    tlBase.width = w * dpr; tlBase.height = h * dpr;
    const ctx = tlBase.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const n = ds.n;
    for (let x = 0; x < w; x++) {
      const i0 = Math.floor(x * n / w), i1 = Math.max(i0 + 1, Math.floor((x + 1) * n / w));
      let other = 0, yfix = 0, yraw = 0, out = 0, ok = 0;
      for (let i = i0; i < i1 && i < n; i++) {
        const c = S.cls[i];
        if (c === E.CLASS.OTHER) other++;
        else if (c === E.CLASS.YOPEN) { if (S.mask[i]) yfix++; else yraw++; }
        else if (c === E.CLASS.OUTAGE) { if (S.mask[i]) yfix++; else out++; }
        else if (S.mask[i]) yfix++; else ok++;
      }
      let col = '#4fd67a';
      if (other) col = '#ff5d5d';
      else if (yraw) col = '#ffb454';
      else if (yfix) col = '#5aa9ff';
      else if (out > ok) col = '#3a4552';
      ctx.fillStyle = col; ctx.fillRect(x, 0, 1, 30);
    }
    ctx.fillStyle = '#5a6774'; ctx.font = '9px monospace';
    let prev = '';
    for (let i = 0; i < n; i++) {
      const m = ds.dayKey[i].slice(0, 7);
      if (m !== prev) {
        prev = m; const x = Math.floor(i * w / n);
        ctx.fillRect(x, 30, 1, 5); ctx.fillText(m, Math.min(x + 2, w - 40), 46);
      }
    }
  }
  function drawTimeline() {
    const cv = $('tlCanvas'), ctx = cv.getContext('2d');
    const w = Math.max(200, cv.clientWidth), h = 56, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(tlBase, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const x = S.idx * w / S.ds.n;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(Math.min(w - 2, x), 0, 2, 34);
  }
  $('tlCanvas').addEventListener('click', e => {
    if (!S.ds) return;
    const r = e.currentTarget.getBoundingClientRect();
    render(Math.max(0, Math.min(S.ds.n - 1, Math.floor((e.clientX - r.left) / r.width * S.ds.n))));
  });

  // ============================================================ ตั้งค่าการแก้ไขจากช่องกรอก
  function corrFromInputs() {
    const num = (id, def) => { const v = parseFloat($(id).value); return isFinite(v) ? v : def; };
    S.corr = E.sanitizeCorr({
      auto: S.corr.auto, phi: num('corrPhi', 60), tolOk: num('corrTolOk', 10),
      yCenter: num('corrYCenter', 180), tolY: num('corrTolY', 20), magMode: $('corrMag').value, manual: S.corr.manual,
    });
    refreshCorrection();
  }
  function corrToInputs() {
    const c = S.corr;
    $('corrPhi').value = c.phi; $('corrTolOk').value = c.tolOk;
    $('corrYCenter').value = c.yCenter; $('corrTolY').value = c.tolY; $('corrMag').value = c.magMode;
  }
  ['corrPhi', 'corrTolOk', 'corrYCenter', 'corrTolY', 'corrMag'].forEach(id => {
    $(id).addEventListener('input', corrFromInputs); $(id).addEventListener('change', corrFromInputs);
  });
  const toggleYopenFix = () => { if (!S.ds) return; S.corr.auto = !S.corr.auto; refreshCorrection(); };
  $('fixYopenBtn').addEventListener('click', toggleYopenFix);
  $('fixYopenChk').addEventListener('change', e => { if (!S.ds) { e.target.checked = false; return; } S.corr.auto = e.target.checked; refreshCorrection(); });
  $('yopenWarnBtn').addEventListener('click', toggleYopenFix);
  $('phiFromData').addEventListener('click', () => {
    if (S.healthy && isFinite(S.healthy.sep)) { $('corrPhi').value = Math.round(S.healthy.sep * 10) / 10; corrFromInputs(); }
  });
  $('manAdd').addEventListener('click', () => {
    if (!S.ds) return;
    const a = E.parseTime($('manFrom').value), b = E.parseTime($('manTo').value);
    if (!isFinite(a) || !isFinite(b) || b < a) { setMsg('ช่วงเวลาที่กำหนดเองไม่ถูกต้อง (ต้องกรอกทั้งสองช่องและ "ถึง" ไม่ก่อน "ตั้งแต่")', 'error'); return; }
    setMsg('');
    S.corr.manual.push({ fromMin: a, toMin: b, action: $('manAction').value });
    refreshCorrection();
  });
  $('manList').addEventListener('click', e => {
    const k = e.target.getAttribute && e.target.getAttribute('data-del');
    if (k == null) return;
    S.corr.manual.splice(+k, 1); refreshCorrection();
  });

  // ============================================================ สมมติฐานการต่อสาย (4 role)
  const vR_src = $('vR_src'), vR_off = $('vR_off'), vB_src = $('vB_src'), vB_off = $('vB_off');
  const iR_src = $('iR_src'), iR_off = $('iR_off'), iB_src = $('iB_src'), iB_off = $('iB_off');
  const presetSelect = $('presetSelect'), globalRotate = $('globalRotate');
  function configFromInputs() {
    return {
      vR: { src: vR_src.value, off: +vR_off.value || 0 }, vB: { src: vB_src.value, off: +vB_off.value || 0 },
      iR: { src: iR_src.value, off: +iR_off.value || 0 }, iB: { src: iB_src.value, off: +iB_off.value || 0 },
    };
  }
  function configToInputs(c) {
    vR_src.value = c.vR.src; vR_off.value = c.vR.off; vB_src.value = c.vB.src; vB_off.value = c.vB.off;
    iR_src.value = c.iR.src; iR_off.value = c.iR.off; iB_src.value = c.iB.src; iB_off.value = c.iB.off;
  }
  presetSelect.addEventListener('change', () => {
    const k = presetSelect.value;
    if (k !== 'custom' && E.PRESETS[k]) configToInputs(E.PRESETS[k]);
    S.preset = k; S.cfg = configFromInputs(); refreshPower();
  });
  [vR_src, vR_off, vB_src, vB_off, iR_src, iR_off, iB_src, iB_off].forEach(el => {
    const h = () => { presetSelect.value = 'custom'; S.preset = 'custom'; S.cfg = configFromInputs(); refreshPower(); };
    el.addEventListener('input', h); el.addEventListener('change', h);
  });
  $('resetBtn').addEventListener('click', () => {
    presetSelect.value = 'orig'; S.preset = 'orig'; configToInputs(E.PRESETS.orig); S.cfg = configFromInputs(); refreshPower();
  });

  // ============================================================ K / ขนาดกระแส / มิเตอร์ / ไฟล์
  $('kInput').addEventListener('input', () => {
    const v = parseFloat($('kInput').value);
    if (!(v > 0)) return;
    S.K = v; S.kSource = 'ผู้ใช้กำหนด'; $('kNote').textContent = S.kSource;
    refreshPower();
  });
  $('iScale').addEventListener('input', () => {
    const v = parseFloat($('iScale').value);
    if (!(v > 0)) return;
    S.ifull = v; updateScaleLabels(); if (S.ds) render(S.idx);
  });
  $('iScaleAuto').addEventListener('click', () => { S.ifull = S.ifullAuto; $('iScale').value = S.ifull; updateScaleLabels(); if (S.ds) render(S.idx); });
  $('iMode').addEventListener('change', () => { S.iMode = $('iMode').value; refreshSources(); });
  $('estMode').addEventListener('change', () => { if (!S.ds) return; S.est = $('estMode').value; E.prepare(S.ds, S.est); S.est = S.ds.est; $('estMode').value = S.est; refreshSources(); });
  $('meterSel').addEventListener('change', () => { S.meter = $('meterSel').value; loadDataset(); });
  $('fileInput').addEventListener('change', e => { const f = e.target.files[0]; if (f) handleFile(f); });
  const dz = $('dropZone');
  ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('over'); }));
  document.addEventListener('drop', e => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) handleFile(f); });

  // บันทึก / โหลดการตั้งค่า
  function download(name, content, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: type || 'text/csv;charset=utf-8' }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('saveCfgBtn').addEventListener('click', () => {
    download('vectorviewer_settings.json', JSON.stringify({
      app: 'VectorViewer', version: 1, K: S.K, iMode: S.iMode, est: S.est, iScale: S.ifull, preset: S.preset, cfg: S.cfg, corr: S.corr,
    }, null, 2), 'application/json');
  });
  $('loadCfgBtn').addEventListener('click', () => $('cfgFile').click());
  $('cfgFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (j.app !== 'VectorViewer') throw new Error('ไม่ใช่ไฟล์ตั้งค่าของ VectorViewer');
      if (j.K > 0) { S.K = +j.K; $('kInput').value = S.K; S.kSource = 'จากไฟล์ตั้งค่า'; $('kNote').textContent = S.kSource; }
      if (j.iScale > 0) { S.ifull = +j.iScale; $('iScale').value = S.ifull; updateScaleLabels(); }
      if (j.iMode === 'avg' || j.iMode === 'inst') { S.iMode = j.iMode; $('iMode').value = j.iMode; }
      if ((j.est === 'pfavg' || j.est === 'angle') && S.ds) { E.prepare(S.ds, j.est); S.est = S.ds.est; $('estMode').value = S.est; }
      const okCfg = j.cfg && ['vR', 'vB', 'iR', 'iB'].every(k => j.cfg[k] && ['V1', 'V3', 'I1', 'I3'].includes(j.cfg[k].src) && isFinite(+j.cfg[k].off));
      if (okCfg) { S.cfg = clone(j.cfg); configToInputs(S.cfg); S.preset = j.preset || 'custom'; presetSelect.value = ['orig', 'swap180', 'swap0', 'invR', 'invB', 'swapV'].includes(S.preset) ? S.preset : 'custom'; }
      S.corr = E.sanitizeCorr(j.corr); corrToInputs();
      setMsg('โหลดการตั้งค่าแล้ว', 'ok');
      refreshSources();
    } catch (err) { setMsg('โหลดการตั้งค่าไม่สำเร็จ: ' + err.message, 'error'); }
    e.target.value = '';
  });

  // ============================================================ vector diagram
  const slider = $('slider'), idxLabel = $('idxLabel'), timeLabel = $('timeLabel'), daySelect = $('daySelect');
  const CX = 180, CY = 180, R_OUT = 130;
  function updateScaleLabels() {
    document.querySelectorAll('.vfull').forEach(e => { e.textContent = S.vfull; });
    document.querySelectorAll('.ifull').forEach(e => { e.textContent = S.ifull; });
  }
  const IMAX_DRAW = 1.3;                      // ลูกศร I ยาวสุด = 1.3 เท่าของวงนอก (กันล้นภาพ)
  function polar(mag, ang, scale) { const r = ang * Math.PI / 180; return [CX + mag * scale * Math.cos(r), CY - mag * scale * Math.sin(r)]; }
  function arrow(x2, y2, color, width, dash) {
    if (Math.hypot(x2 - CX, y2 - CY) < 0.5) return '';
    const a = Math.atan2(CY - y2, x2 - CX), L = 9;
    const h1 = [x2 - L * Math.cos(a - Math.PI / 7), y2 + L * Math.sin(a - Math.PI / 7)];
    const h2 = [x2 - L * Math.cos(a + Math.PI / 7), y2 + L * Math.sin(a + Math.PI / 7)];
    return `<line x1="${CX}" y1="${CY}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"${dash ? ' stroke-dasharray="4 3"' : ''}/>` +
           `<polygon points="${x2},${y2} ${h1[0]},${h1[1]} ${h2[0]},${h2[1]}" fill="${color}"/>`;
  }
  function gridSvg() {
    let g = '';
    [1, 2 / 3, 1 / 3].forEach(f => { g += `<circle cx="${CX}" cy="${CY}" r="${R_OUT * f}" fill="none" stroke="#1c2733"/>`; });
    [1 / 3, 2 / 3, 1].forEach(f => {                      // ป้ายค่าแต่ละขีด: กระแส (เขียว) / แรงดัน (ขาว) ตามแกน 270°
      const r = R_OUT * f, fx = v => (Math.round(v * 100) / 100).toString();
      g += `<text x="${CX + 4}" y="${CY + r - 2}" font-size="8" fill="#7ee787">${fx(S.ifull * f)} A</text><text x="${CX - 4}" y="${CY + r - 2}" font-size="8" fill="#9aa7b4" text-anchor="end">${fx(S.vfull * f)} V</text>`;
    });
    for (let a = 0; a < 360; a += 30) {
      const [x, y] = polar(138, a, 1), [tx, ty] = polar(148, a, 1);
      g += `<line x1="${CX}" y1="${CY}" x2="${x}" y2="${y}" stroke="#182028"/>` +
           `<text x="${tx}" y="${ty}" fill="#4a5866" font-size="9" text-anchor="middle" dominant-baseline="middle">${a}°</text>`;
    }
    return g;
  }
  function buildSVG(el, v1m, v1a, v3m, v3a, i1m, i1a, i3m, i3a, rot) {
    const VS = R_OUT / S.vfull, IS = R_OUT / S.ifull;
    v1a = norm360(v1a + rot); v3a = norm360(v3a + rot); i1a = norm360(i1a + rot); i3a = norm360(i3a + rot);
    const [a1x, a1y] = polar(v1m, v1a, VS), [a3x, a3y] = polar(v3m, v3a, VS);
    let s = gridSvg();
    // Vrb = V1 − V3 (เส้นประเทา)
    const vx = v1m * Math.cos(v1a * Math.PI / 180) - v3m * Math.cos(v3a * Math.PI / 180);
    const vy = v1m * Math.sin(v1a * Math.PI / 180) - v3m * Math.sin(v3a * Math.PI / 180);
    s += arrow(CX + vx * VS, CY - vy * VS, 'var(--vrb-color)', 1.6, true);
    s += arrow(a1x, a1y, 'var(--v-color)', 3);
    s += arrow(a3x, a3y, 'var(--v3-color)', 3);
    const cap = m => Math.min(m, S.ifull * IMAX_DRAW);
    let p = polar(cap(i1m), i1a, IS); s += arrow(p[0], p[1], 'var(--i-color)', 2.5);
    p = polar(cap(i3m), i3a, IS);     s += arrow(p[0], p[1], 'var(--i3-color)', 2.5);
    el.innerHTML = s;
  }
  function pfCell(label, val) {
    if (val == null || !isFinite(val)) return `<div><span class="k">${label}</span><span class="v">-</span></div>`;
    const c = val < 0 ? 'pf-bad' : (Math.abs(val) > 0.8 ? 'pf-good' : '');
    return `<div><span class="k">${label}</span><span class="v ${c}">${val.toFixed(3)}</span></div>`;
  }
  const numCell = (label, v) => `<div><span class="k">${label}</span><span class="v">${v.toFixed(2)}</span></div>`;
  function powerBlock(h, L) {
    return `<div class="section">kW / kVAR / kVA</div>
      ${numCell('P' + L('R') + ' (kW)', h.R.P)} ${numCell('Q' + L('R') + ' (kVAR)', h.R.Q)}
      ${numCell('P' + L('B') + ' (kW)', h.B.P)} ${numCell('Q' + L('B') + ' (kVAR)', h.B.Q)}
      ${numCell('P total (kW)', h.P_tot)} ${numCell('Q total (kVAR)', h.Q_tot)}
      ${numCell('S total (kVA)', h.S_tot)} ${pfCell('PF total', h.PF_tot)}`;
  }
  function statusChip(i) {
    const c = S.cls[i];
    return S.mask[i] ? `<span class="chip fixed">แก้แรงดันแล้ว (${E.CLASS_NAME[c]})</span>`
                     : `<span class="chip ${CLASS_KEY[c]}">${E.CLASS_NAME[c]}</span>`;
  }

  function render(idx) {
    if (!S.ds || !S.recP) return;
    S.idx = idx;
    const ds = S.ds, d = S.rec[idx], o = S.recP[idx], c0 = S.cor0[idx], h = S.corP[idx];
    const rot = +globalRotate.value || 0;
    slider.value = idx; idxLabel.textContent = idx; timeLabel.textContent = ds.tstr[idx]; daySelect.value = ds.dayKey[idx];

    buildSVG($('svgOrig'), d.v1m, d.v1a, d.v3m, d.v3a, d.i1m, d.i1d, d.i3m, d.i3d, rot);   // ทิศกระแส = ตามมุมที่วัดจริง
    buildSVG($('svgHyp'), h.R.Vm, h.R.Va, h.B.Vm, h.B.Va, h.R.Im, h.R.Iad, h.B.Im, h.B.Iad, $('pinV').checked ? rot - h.R.Va : rot);

    const warn = S.cls[idx] !== E.CLASS.OK && S.cls[idx] !== E.CLASS.OUTAGE;
    const pfR = ds.hasPF ? ds.pf1[idx] : o.R.pf, pfB = ds.hasPF ? ds.pf3[idx] : o.B.pf;
    $('readoutOrig').innerHTML =
      `<div><span class="k">สถานะแถว</span><span class="v">${statusChip(idx)}</span></div>
       <div><span class="k">V1 / V3</span><span class="v">${fmt(d.v1m)} V / ${fmt(d.v3m)} V</span></div>
       <div><span class="k">I1 / I3 (${S.iMode === 'inst' ? 'ขณะวัด' : 'เฉลี่ย'})</span><span class="v">${d.i1m} A / ${d.i3m} A</span></div>
       <div><span class="k">∠V3 เทียบ V1 (ปกติ ≈ ${S.corr.phi}°)</span><span class="v ${warn ? 'v-warn' : ''}">${fmt(norm360(d.v3a - d.v1a))}°${warn ? ' ⚠' : ''}</span></div>
       <div><span class="k">|Vrb| = |V1 − V3|</span><span class="v">${fmt(Math.hypot(d.v1m * Math.cos(d.v1a * Math.PI / 180) - d.v3m * Math.cos(d.v3a * Math.PI / 180), d.v1m * Math.sin(d.v1a * Math.PI / 180) - d.v3m * Math.sin(d.v3a * Math.PI / 180)))} V</span></div>
       <div><span class="k">lag ที่ใช้คำนวณ R / B</span><span class="v">${fmt(S.ds.lag1[idx])}° (${S.ds.src1[idx] ? 'PF' : 'มุม'}) / ${fmt(S.ds.lag3[idx])}° (${S.ds.src3[idx] ? 'PF' : 'มุม'})</span></div>
       <div><span class="k">lag ตามมุมที่วัด R / B</span><span class="v">${fmt(norm360(S.ds.a1[idx]))}° / ${fmt(norm360(S.ds.a3[idx]))}°</span></div>
       <div><span class="k">∠Ir, ∠Ib ตามมุมที่วัด (CCW)</span><span class="v">${fmt(d.i1d)}° / ${fmt(d.i3d)}°</span></div>
       ${pfCell('PF1 (R) รายงาน', pfR)} ${pfCell('PF3 (B) รายงาน', pfB)}
       ${pfCell('PF จากมุม R = cos(Angle_L1)', Math.cos(S.ds.a1[idx] * Math.PI / 180))} ${pfCell('PF จากมุม B = cos(Angle_L3)', Math.cos(S.ds.a3[idx] * Math.PI / 180))}
       ${powerBlock(o, r => '_' + r)}`;

    $('readoutHyp').innerHTML =
      `<div><span class="k">สถานะแถว</span><span class="v">${statusChip(idx)}</span></div>
       <div><span class="k">V(R) / V(B)</span><span class="v ${S.mask[idx] ? 'v-fix' : ''}">${fmt(h.R.Vm)} V / ${fmt(h.B.Vm)} V</span></div>
       <div><span class="k">I(R) / I(B)</span><span class="v">${h.R.Im.toFixed(3)} A / ${h.B.Im.toFixed(3)} A</span></div>
       <div><span class="k">∠V(R), ∠V(B) (CCW)</span><span class="v ${S.mask[idx] ? 'v-fix' : ''}">${fmt(h.R.Va)}° / ${fmt(h.B.Va)}°</span></div>
       <div><span class="k">∠I(R), ∠I(B) ตามมุมที่วัด (CCW)</span><span class="v">${fmt(h.R.Iad)}° / ${fmt(h.B.Iad)}°</span></div>
       <div><span class="k">kWh / kVARh ช่วงนี้</span><span class="v">${(h.P_tot * ds.intervalMin / 60).toFixed(2)} / ${(h.Q_tot * ds.intervalMin / 60).toFixed(2)}</span></div>
       ${pfCell('PF(R)', h.R.pf)} ${pfCell('PF(B)', h.B.pf)}
       ${powerBlock(h, r => '(' + r + ')')}`;
    drawTimeline();
    renderExplain(idx);
  }
  slider.addEventListener('input', () => render(+slider.value));
  daySelect.addEventListener('change', () => {
    const r = S.dayRanges.find(x => x.key === daySelect.value);
    if (r) render(r.start);
  });
  const step = () => +$('stepSel').value || 1;
  $('prevBtn').addEventListener('click', () => S.ds && render(Math.max(0, S.idx - step())));
  $('nextBtn').addEventListener('click', () => S.ds && render(Math.min(S.ds.n - 1, S.idx + step())));
  globalRotate.addEventListener('input', () => render(S.idx));
  $('pinV').addEventListener('change', () => S.ds && render(S.idx));
  let playing = false, timer = null;
  $('playBtn').addEventListener('click', e => {
    playing = !playing; e.target.textContent = playing ? '⏸ Pause' : '▶ Play';
    if (playing) timer = setInterval(() => { if (!S.ds) return; let n = S.idx + step(); if (n > S.ds.n - 1) n = 0; render(n); }, 180);
    else clearInterval(timer);
  });

  // ============================================================ อธิบายการแก้ Y-open ทีละขั้น (ภาพเวกเตอร์)
  const EX = { CX: 180, CY: 180, W: 360 };
  const exPt = (mag, ang, sc, ox, oy) => [ox + mag * sc * Math.cos(ang * Math.PI / 180), oy - mag * sc * Math.sin(ang * Math.PI / 180)];
  function exArrow(x1, y1, x2, y2, color, w, dash) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 0.5) return '';
    const a = Math.atan2(y1 - y2, x2 - x1), L = Math.min(9, len * 0.5);
    const h1 = [x2 - L * Math.cos(a - Math.PI / 7), y2 + L * Math.sin(a - Math.PI / 7)], h2 = [x2 - L * Math.cos(a + Math.PI / 7), y2 + L * Math.sin(a + Math.PI / 7)];
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"${dash ? ' stroke-dasharray="5 4"' : ''}/>` +
           `<polygon points="${x2},${y2} ${h1[0]},${h1[1]} ${h2[0]},${h2[1]}" fill="${color}"/>`;
  }
  const exText = (x, y, t, color, anchor) => `<text x="${x}" y="${y}" fill="${color || '#c9d4df'}" font-size="10.5" text-anchor="${anchor || 'middle'}" paint-order="stroke" stroke="#0e1319" stroke-width="3">${t}</text>`;
  function exGrid() {
    let g = '';
    for (const r of [60, 120]) g += `<circle cx="${EX.CX}" cy="${EX.CY}" r="${r}" fill="none" stroke="#1c2733"/>`;
    g += `<line x1="${EX.CX - 150}" y1="${EX.CY}" x2="${EX.CX + 150}" y2="${EX.CY}" stroke="#1c2733"/><line x1="${EX.CX}" y1="${EX.CY - 150}" x2="${EX.CX}" y2="${EX.CY + 150}" stroke="#1c2733"/>`;
    return g + `<text x="${EX.CX + 154}" y="${EX.CY + 4}" fill="#4a5866" font-size="9" text-anchor="end">0°</text>`;
  }
  // เส้นโค้งมุมจาก a0 ไปยัง a1 (ทางสั้น) รัศมี r พร้อมป้าย
  function exArc(a0, a1, r, color, label, dash) {
    const d = E.wrap180(a1 - a0), pts = [];
    for (let k = 0; k <= 24; k++) { const [x, y] = exPt(r, a0 + d * k / 24, 1, EX.CX, EX.CY); pts.push(x.toFixed(1) + ',' + y.toFixed(1)); }
    const [lx, ly] = exPt(r + 12, a0 + d / 2, 1, EX.CX, EX.CY);
    return `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.4"${dash ? ' stroke-dasharray="3 3"' : ''}/>` + exText(lx, ly + 3, label, color);
  }
  const exStep = (n, title, svg, cap) => `<div class="exstep"><h3>ขั้น ${n} — ${title}</h3><svg viewBox="0 0 360 360">${svg}</svg><p>${cap}</p></div>`;

  function renderExplain(idx) {
    const grid = $('exGrid'), msg = $('exMsg');
    if (!S.ds || !S.rec) return;
    const ds = S.ds;
    if (!(S.cls[idx] === E.CLASS.YOPEN || S.mask[idx])) {
      grid.innerHTML = '';
      msg.hidden = false;
      msg.innerHTML = `แถว ${esc(ds.tstr[idx])} เป็น "${E.CLASS_NAME[S.cls[idx]]}" — ไม่มีการแก้แรงดันให้อธิบาย ; เลือกแถวที่เป็น Y-open (แถบสถานะสีส้ม/ฟ้า) <button class="small" id="exJump">ไปแถว Y-open แรก</button>`;
      const b = $('exJump');
      if (b) b.onclick = () => { const k = S.cls.findIndex(c => c === E.CLASS.YOPEN); if (k >= 0) render(k); };
      return;
    }
    msg.hidden = true;
    const d = S.rec[idx], phi = S.corr.phi, comb = S.K / 1000;
    const f = E.fixVoltage(d.v1m, d.v1a, d.v3m, d.v3a, S.corr, S.healthy);
    const n = (x, k = 1) => (Math.round(x * 10 ** k) / 10 ** k).toString();
    const lagOld1 = E.wrap180(d.v1a - d.i1a), lagOld3 = E.wrap180(d.v3a - d.i3a);
    const lagNew1 = E.wrap180(f.v1a - d.i1a), lagNew3 = E.wrap180(f.v3a - d.i3a);
    const CX = EX.CX, CY = EX.CY, I1 = d.i1m, I3 = d.i3m;
    const IS = 105 / Math.max(I1, I3, 1e-9);
    const cur = (ox, oy) => { const a = exPt(I1, d.i1a, IS, ox, oy), b = exPt(I3, d.i3a, IS, ox, oy); return exArrow(ox, oy, a[0], a[1], 'var(--i-color)', 2.2) + exArrow(ox, oy, b[0], b[1], 'var(--i3-color)', 2.2) + exText(a[0], a[1] - 6, 'Ir', '#ff7b7b') + exText(b[0], b[1] - 6, 'Ib', '#7ee787'); };
    const out = [];

    // ขั้น 1 : ค่าที่มิเตอร์วัดได้
    {
      const sc = 105 / Math.max(d.v1m, d.v3m);
      const a = exPt(d.v1m, d.v1a, sc, CX, CY), b = exPt(d.v3m, d.v3a, sc, CX, CY);
      let g = exGrid() + exArrow(CX, CY, a[0], a[1], 'var(--v-color)', 3) + exArrow(CX, CY, b[0], b[1], 'var(--v3-color)', 3) + cur(CX, CY);
      g += exText(a[0] + (a[0] > CX ? -4 : 4), a[1] + 14, `U1′ ${n(d.v1m)} V`, '#fff', a[0] > CX ? 'end' : 'start') + exText(b[0] + (b[0] > CX ? -4 : 4), b[1] + 14, `U3′ ${n(d.v3m)} V`, '#ff8a3d', b[0] > CX ? 'end' : 'start');
      out.push(exStep(1, 'สิ่งที่มิเตอร์วัดได้ (ผิด)', g,
        `Y ขาด → U1′ และ U3′ เหลือ <b>${n(d.v1m)} / ${n(d.v3m)} V</b> (ควรเป็น ~113 V) และอยู่ <b>${n(E.norm360(d.v3a - d.v1a))}°</b> จากกัน (ควรเป็น ${phi}°) ; มิเตอร์ตั้ง U1′ เป็น 0° เสมอ`));
    }
    // ขั้น 2 : Vrb = U1' - U3'
    {
      const sc = 100 / Math.max(f.vrb, d.v1m, d.v3m);
      const o = [CX - 20, CY + 40];
      const a = exPt(d.v1m, d.v1a, sc, o[0], o[1]);                       // ปลาย U1'
      const e = exPt(d.v3m, d.v3a + 180, sc, a[0], a[1]);                // จากปลาย U1' ลบ U3'
      // Vrb วาดเป็นลูกศรขนานด้านข้างของโซ่ U1′ + (−U3′) เพื่อไม่ให้บังกัน (วิธีวาดการบวกเวกเตอร์มาตรฐาน)
      const vx = e[0] - o[0], vy = e[1] - o[1], vl = Math.hypot(vx, vy) || 1, off = [-vy / vl * 22, vx / vl * 22];
      const o2 = [o[0] + off[0], o[1] + off[1]], e2 = [e[0] + off[0], e[1] + off[1]];
      let g = exGrid();
      g += exArrow(o[0], o[1], a[0], a[1], 'var(--v-color)', 2.6) + exArrow(a[0], a[1], e[0], e[1], 'var(--v3-color)', 2.6);
      g += `<line x1="${o[0]}" y1="${o[1]}" x2="${o2[0]}" y2="${o2[1]}" stroke="#5a6774" stroke-dasharray="2 3"/><line x1="${e[0]}" y1="${e[1]}" x2="${e2[0]}" y2="${e2[1]}" stroke="#5a6774" stroke-dasharray="2 3"/>`;
      g += exArrow(o2[0], o2[1], e2[0], e2[1], 'var(--vrb-color)', 3.4);
      g += exText((o[0] + a[0]) / 2, Math.min(o[1], a[1]) - 22, `U1′ ${n(d.v1m)} V`, '#fff') + exText((a[0] + e[0]) / 2, Math.min(a[1], e[1]) - 8, `−U3′ ${n(d.v3m)} V`, '#ff8a3d') + exText((o2[0] + e2[0]) / 2, Math.max(o2[1], e2[1]) + 18, `Vrb = ${n(f.vrb)} V`, '#c9d4df');
      const near = Math.abs(E.wrap180(d.v3a + 180 - d.v1a)) < 15;                  // U1′ กับ −U3′ ชี้เกือบทิศเดียวกัน -> ต่อกันเป็นเส้นตรง
      if (near) g += exText(CX, 318, 'U1′ กับ −U3′ ชี้ทิศเกือบเดียวกัน จึงต่อกันเป็นเส้นตรง', '#8b98a5') + exText(CX, 334, `${n(d.v1m)} + ${n(d.v3m)} ≈ ${n(f.vrb)} V`, '#8b98a5');
      out.push(exStep(2, 'หา Vrb = U1′ − U3′', g,
        `ต่อหัวลูกศร: U1′ แล้วต่อด้วย −U3′ ได้ <b>Vrb = ${n(f.vrb)} V ∠${n(f.argVrb)}°</b> ; จุดร่วมที่ลอยอยู่หักล้างกันหมดในการลบ จึง<b>ค่านี้ยังถูกต้อง</b>`));
    }
    // ขั้น 3 : สร้าง Vry, Vby จริง
    {
      const sc = 100 / Math.max(f.v1m, f.vrb);
      const o = [CX - 40, CY + 50];
      const a = exPt(f.v1m, f.v1a, sc, o[0], o[1]), b = exPt(f.v3m, f.v3a, sc, o[0], o[1]);
      const e = exPt(f.v3m, f.v3a + 180, sc, a[0], a[1]);
      let g = exGrid() + exArrow(o[0], o[1], exPt(d.v1m, d.v1a, sc, o[0], o[1])[0], exPt(d.v1m, d.v1a, sc, o[0], o[1])[1], '#5a6774', 1.2, true) + exArrow(o[0], o[1], exPt(d.v3m, d.v3a, sc, o[0], o[1])[0], exPt(d.v3m, d.v3a, sc, o[0], o[1])[1], '#5a6774', 1.2, true);
      g += exArrow(o[0], o[1], exPt(f.vrb, f.argVrb, sc, o[0], o[1])[0], exPt(f.vrb, f.argVrb, sc, o[0], o[1])[1], 'var(--vrb-color)', 2.2, true);
      g += exArrow(o[0], o[1], a[0], a[1], 'var(--v-color)', 3.4) + exArrow(o[0], o[1], b[0], b[1], 'var(--v3-color)', 3.4) + exArrow(a[0], a[1], e[0], e[1], 'var(--v3-color)', 1.6, true);
      g += exArc(f.v1a, f.v3a, 34, '#c9d4df', `${phi}°`);
      g += exText(a[0] + 4, a[1] + 14, `Vry ${n(f.v1m)} V ∠${n(f.v1a)}°`, '#fff', 'start') + exText(b[0], b[1] - 8, `Vby ∠${n(f.v3a)}°`, '#ff8a3d');
      out.push(exStep(3, 'สร้างแรงดันจริงกลับ', g,
        `สมมติสมดุล Vby นำ Vry <b>${phi}°</b> → Vrb = Vry − Vby ต้องเป็นสามเหลี่ยมด้านเท่า จึงได้ <b>|V| = |Vrb| = ${n(f.v1m)} V</b>, ∠Vry = ∠Vrb + 90° − ${phi / 2}° = <b>${n(f.v1a)}°</b>, ∠Vby = <b>${n(f.v3a)}°</b> (ลูกศรประเทา = U′ เดิม)`));
    }
    // ขั้น 4 : กระแสคงเดิม มุม (lag) เปลี่ยน
    {
      const sc = 100 / Math.max(f.v1m, d.v1m, d.v3m);
      const A = (m, ang, c, w, dash) => { const p = exPt(m, ang, sc, CX, CY); return exArrow(CX, CY, p[0], p[1], c, w, dash); };
      let g = exGrid() + A(d.v1m, d.v1a, '#7f8a96', 1.4, true) + A(d.v3m, d.v3a, '#7f8a96', 1.4, true) + A(f.v1m, f.v1a, 'var(--v-color)', 3) + A(f.v3m, f.v3a, 'var(--v3-color)', 3) + cur(CX, CY);
      g += exArc(d.i1a, d.v1a, 40, '#8a97a4', `เดิม ${n(lagOld1, 0)}°`, true) + exArc(d.i1a, f.v1a, 62, '#ff7b7b', `ใหม่ ${n(lagNew1, 0)}°`);
      g += exArc(d.i3a, d.v3a, 40, '#8a97a4', `เดิม ${n(lagOld3, 0)}°`, true) + exArc(d.i3a, f.v3a, 62, '#7ee787', `ใหม่ ${n(lagNew3, 0)}°`);
      out.push(exStep(4, 'กระแสอยู่ที่เดิม — มุมเปลี่ยน', g,
        `กระแสไม่ผิดจึงไม่ขยับ แต่แรงดันหมุนไป <b>R ${n(E.wrap180(f.v1a - d.v1a), 0)}°, B ${n(E.wrap180(f.v3a - d.v3a), 0)}°</b> → มุมระหว่าง V กับ I (lag, + = I ตามหลัง V) เปลี่ยน: <b>R ${n(lagOld1, 0)}° → ${n(lagNew1, 0)}°</b>, <b>B ${n(lagOld3, 0)}° → ${n(lagNew3, 0)}°</b> (เส้นประ = แรงดัน/มุมเดิม)`));
    }
    // ขั้น 5 : ผลกำลัง
    {
      const old = E.computeRecord(d, E.PRESETS.orig, comb);
      const nu = E.computeRecord(Object.assign({}, d, { v1m: f.v1m, v1a: f.v1a, v3m: f.v3m, v3a: f.v3a }), E.PRESETS.orig, comb);
      const rows = [['P R', old.R.P, nu.R.P], ['P B', old.B.P, nu.B.P], ['P รวม kW', old.P_tot, nu.P_tot], ['Q R', old.R.Q, nu.R.Q], ['Q B', old.B.Q, nu.B.Q], ['Q รวม kVAR', old.Q_tot, nu.Q_tot]];
      const mx = Math.max(...rows.flatMap(r => [Math.abs(r[1]), Math.abs(r[2])]), 1e-9), x0 = 190, sc = 120 / mx;
      let g = `<line x1="${x0}" y1="20" x2="${x0}" y2="340" stroke="#3a4552"/>`;
      rows.forEach((r, k) => {
        const y = 28 + k * 53, bar = (v, yy, c) => `<rect x="${v >= 0 ? x0 : x0 + v * sc}" y="${yy}" width="${Math.max(1, Math.abs(v) * sc)}" height="13" fill="${c}"/>` + exText(v >= 0 ? x0 + v * sc + 4 : x0 + v * sc - 4, yy + 11, n(v, 1), c, v >= 0 ? 'start' : 'end');
        g += exText(8, y + 18, r[0], '#c9d4df', 'start') + bar(r[1], y, '#7f8a96') + bar(r[2], y + 18, '#5aa9ff');
      });
      g += `<rect x="8" y="346" width="9" height="9" fill="#7f8a96"/>` + exText(21, 354, 'ก่อนแก้', '#8b98a5', 'start') + `<rect x="80" y="346" width="9" height="9" fill="#5aa9ff"/>` + exText(93, 354, 'หลังแก้', '#8b98a5', 'start');
      out.push(exStep(5, 'คำนวณกำลังใหม่', g,
        `P = V·I·cos(lag), Q = V·I·sin(lag) ต่อ element แล้วรวม (K = ${S.K}) : <b>P ${n(old.P_tot, 1)} → ${n(nu.P_tot, 1)} kW</b>, <b>Q ${n(old.Q_tot, 1)} → ${n(nu.Q_tot, 1)} kVAR</b> ; ค่ารายช่วง 15 นาที × ${n(ds.intervalMin / 60, 2)} ชม. = kWh / kVARh ที่รวมในตารางสรุป`));
    }
    // ช่องที่ 6: สรุปสมมติฐาน
    out.push(`<div class="exstep"><h3>สมมติฐานที่ใช้</h3><p style="margin-top:0">• ระบบแรงดันสมดุล: |Vry| = |Vby| = |Vrb| (หรือใช้ V เฉลี่ยของช่วงปกติ — เลือกในส่วนตั้งค่า)<br>• ลำดับเฟส R-Y-B: Vby นำ Vry <b>${phi}°</b> (ปรับได้)<br>• กระแสและมุมกระแสที่มิเตอร์วัดถูกต้อง (CT ไม่ได้รับผลจากสาย VT)<br>• แถวนี้ถูกจัดเป็น Y-open เพราะ ∠U1–U3 = ${n(E.norm360(d.v3a - d.v1a))}° ใกล้ ${S.corr.yCenter}° (±${S.corr.tolY}°)<br><br><b>เทียบกับแผง "1.2 หลังแก้ไข":</b> ถ้าติ๊ก "ตรึง V(role R) ที่ 0°" แผงนั้นหมุนภาพทั้งหมด −${n(f.v1a)}° → Vry ${n(f.v1a)}° → 0°, Vby ${n(f.v3a)}° → ${n(E.norm360(f.v3a - f.v1a))}°, Ir ${n(d.i1d)}° → ${n(E.norm360(d.i1d - f.v1a))}°, Ib ${n(d.i3d)}° → ${n(E.norm360(d.i3d - f.v1a))}° (ทิศกระแสในแผงนั้นตามมุมที่วัด) ; ไม่ติ๊กจะเห็นมุมเดียวกับภาพในการ์ดนี้<br><br><b>ข้อจำกัด:</b> เป็นค่าประมาณ ต้องยืนยันหน้างานว่าสาย VT เฟส Y ขาดจริง</p></div>`);
    grid.innerHTML = out.join('');
  }

  // ============================================================ kW/kVAR รายวัน
  const daySlider = $('daySlider');
  function fmtTick(v, range) { return v.toFixed(range < 10 ? 2 : range < 100 ? 1 : 0); }
  function dayLineChart(cv, key) {
    const ds = S.ds, dr = S.dayRanges[+daySlider.value];
    const ctx = cv.getContext('2d'), w = cv.clientWidth, h = 260, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const padL = 52, padR = 10, padT = 18, padB = 20, plotW = w - padL - padR, plotH = h - padT - padB;
    const roles = ['R', 'B', 'T'];
    const pick = (rec, role) => role === 'R' ? rec.R[key] : role === 'B' ? rec.B[key] : (key === 'P' ? rec.P_tot : rec.Q_tot);
    let yMin = Infinity, yMax = -Infinity;
    for (let i = dr.start; i <= dr.end; i++) roles.forEach(r => {
      for (const v of [pick(S.recP[i], r), pick(S.corP[i], r)]) { if (v < yMin) yMin = v; if (v > yMax) yMax = v; }
    });
    if (!isFinite(yMin)) { yMin = -1; yMax = 1; }
    if (yMin === yMax) { yMin -= 1; yMax += 1; }
    const pad = (yMax - yMin) * 0.08; yMin -= pad; yMax += pad;
    const xPix = m => padL + plotW * (m / 1440), yPix = v => padT + plotH * (1 - (v - yMin) / (yMax - yMin));
    ctx.lineWidth = 1; ctx.font = '9px monospace';
    for (let s = 0; s <= 4; s++) {
      const v = yMin + (yMax - yMin) * s / 4, y = yPix(v);
      ctx.strokeStyle = '#243040'; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = '#5a6774'; ctx.fillText(fmtTick(v, yMax - yMin), 4, y + 3);
    }
    for (let hr = 0; hr <= 24; hr += 3) {
      const x = xPix(hr * 60);
      ctx.strokeStyle = '#1a2430'; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke();
      ctx.fillStyle = '#5a6774'; ctx.fillText(String(hr).padStart(2, '0') + ':00', Math.min(x - 12, w - padR - 26), h - 4);
    }
    if (yMin < 0 && yMax > 0) { ctx.strokeStyle = '#3a4552'; ctx.beginPath(); ctx.moveTo(padL, yPix(0)); ctx.lineTo(w - padR, yPix(0)); ctx.stroke(); }
    const colors = { R: '#4fc3f7', B: '#7ee787', T: '#ffb454' };
    const gap = ds.intervalMin * 2;
    function trace(src, dash, role) {
      ctx.beginPath(); ctx.setLineDash(dash); ctx.strokeStyle = colors[role]; ctx.lineWidth = role === 'T' ? 2 : 1.3;
      let prev = null;
      for (let i = dr.start; i <= dr.end; i++) {
        const x = xPix(ds.xmin[i]), y = yPix(pick(src[i], role));
        if (prev === null || ds.xmin[i] - prev > gap) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        prev = ds.xmin[i];
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    roles.forEach(r => { trace(S.recP, [], r); trace(S.corP, [5, 3], r); });
    let lx = padL;
    [['R', colors.R], ['B', colors.B], ['Total', colors.T]].forEach(([label, color]) => {
      ctx.fillStyle = color; ctx.fillRect(lx, 5, 14, 3);
      ctx.fillStyle = '#8b98a5'; ctx.font = '10px monospace'; ctx.fillText(label, lx + 18, 11);
      lx += ctx.measureText(label).width + 40;
    });
    ctx.fillStyle = '#8b98a5'; ctx.fillText('เส้นทึบ=บันทึกเดิม  เส้นประ=หลังแก้ไข', lx + 10, 11);
  }
  function renderDayCharts() {
    if (!S.ds) return;
    const dr = S.dayRanges[+daySlider.value];
    $('dayIdxLabel').textContent = daySlider.value; $('dayLabel').textContent = dr.key;
    dayLineChart($('dayPChart'), 'P'); dayLineChart($('dayQChart'), 'Q');
  }
  daySlider.addEventListener('input', renderDayCharts);
  $('dayPrevBtn').addEventListener('click', () => { daySlider.value = Math.max(0, +daySlider.value - 1); renderDayCharts(); });
  $('dayNextBtn').addEventListener('click', () => { daySlider.value = Math.min(S.dayRanges.length - 1, +daySlider.value + 1); renderDayCharts(); });
  let dayPlaying = false, dayTimer = null;
  $('dayPlayBtn').addEventListener('click', e => {
    dayPlaying = !dayPlaying; e.target.textContent = dayPlaying ? '⏸ Pause' : '▶ Play';
    if (dayPlaying) dayTimer = setInterval(() => { let n = +daySlider.value + 1; if (n > S.dayRanges.length - 1) n = 0; daySlider.value = n; renderDayCharts(); }, 600);
    else clearInterval(dayTimer);
  });

  // ============================================================ ภาพรวม kW / kVAR ตลอดไฟล์
  // v = [R, B, Total (บันทึก), R, B, Total (หลังแก้)] ; ค่าหลังแก้เป็น NaN เมื่อไม่ต่างจากที่บันทึก
  function buildPowerOverview() {
    const ds = S.ds, view = $('ovView').value, stat = $('ovStat').value;
    const vals = (raw, fix, k) => raw[k].concat(fix ? fix[k] : [NaN, NaN, NaN]);
    let rows;
    if (view === 'row') {
      rows = S.recP.map((r, i) => ({ x: ds.tmin[i], i, raw: E.powerOf(r), fix: E.powerDiffers(r, S.corP[i]) ? E.powerOf(S.corP[i]) : null }));
    } else {
      rows = E.powerDaily(ds, S.recP, S.corP, stat).map(d => ({ x: dayNum(d.key) * 1440 + 720, key: d.key, raw: d.raw, fix: d.fix }));
    }
    S.ov = { gap: view === 'row' ? ds.intervalMin * 1.5 : 1440, P: rows.map(r => ({ x: r.x, i: r.i, key: r.key, v: vals(r.raw, r.fix, 'P') })), Q: rows.map(r => ({ x: r.x, i: r.i, key: r.key, v: vals(r.raw, r.fix, 'Q') })) };
    const energy = view === 'day' && stat === 'energy';
    const what = view === 'row' ? 'ทุกแถว 15 นาที' : { mean: 'เฉลี่ยรายวัน', max: 'สูงสุดรายวัน', energy: 'ต่อวัน' }[stat];
    $('ovTitleP').textContent = `${energy ? 'kWh' : 'kW'} — ${what}`;
    $('ovTitleQ').textContent = `${energy ? 'kVARh' : 'kVAR'} — ${what}`;
    $('ovStat').disabled = view === 'row';
    ovChart.draw();
  }
  function ovSeries() {
    const on = ['ovR', 'ovB', 'ovT'].map(id => $(id).checked), names = ['R', 'B', 'Total'], colors = ['#4fc3f7', '#7ee787', '#ffb454'], fixColors = ['#b18cff', '#f2e35c', '#ff5d5d'];
    return [0, 1, 2, 3, 4, 5].filter(k => on[k % 3]).map(k => (k < 3
      ? { k, name: names[k], color: colors[k], dash: [] }
      : { k, name: names[k - 3] + ' หลังแก้', color: fixColors[k - 3], dash: [5, 3] }));
  }
  const ovChart = timeChart({
    pan: 'ovPan', zoomIn: 'ovIn', zoomOut: 'ovOut', all: 'ovAll',
    plots: () => {
      if (!S.ov) return [];
      const marks = [{ x: dayNum(S.dayRanges[+daySlider.value].key) * 1440 + 720, color: '#8b98a5' }], series = ovSeries();
      return [['ovPChart', S.ov.P], ['ovQChart', S.ov.Q]].map(([id, pts]) => ({ cv: $(id), pts, gap: S.ov.gap, series, range: null, marks }));
    },
    // คลิก -> กราฟรายวันด้านล่างไปวันนั้น
    onPick: (x, cv) => {
      const p = nearest(cv.id === 'ovPChart' ? S.ov.P : S.ov.Q, x);
      const key = p.key || S.ds.dayKey[p.i];
      daySlider.value = S.dayRanges.findIndex(d => d.key === key);
      renderDayCharts(); ovChart.draw();
    },
  });
  ['ovPChart', 'ovQChart'].forEach(id => ovChart.bind($(id)));
  ['ovView', 'ovStat'].forEach(id => $(id).addEventListener('change', () => S.ds && buildPowerOverview()));
  ['ovR', 'ovB', 'ovT'].forEach(id => $(id).addEventListener('change', () => ovChart.draw()));

  // ============================================================ PF แต่ละเฟส เฉลี่ย 3 ช่วง
  const PFP_DAY_NAME = { all: 'ทุกวัน', wd: 'วันธรรมดา', hol: 'วันหยุด' };
  const PFP_SETS = [['pre', '1 ก่อนพัง', '#4fd67a', []], ['raw', '2 หลังพัง (ดิบ)', '#ff5d5d', []], ['fix', '3 หลังพัง แก้แล้ว', '#5aa9ff', [5, 4]]];
  function renderPfPhases() {
    const ds = S.ds;
    $('pfpEst').textContent = ds.est === 'pfavg' ? 'PF*_avg + ควอดแรนต์จากมุม' : 'มุมขณะวัด';
    let start;
    if (S.pfpStart == null) {                      // อัตโนมัติ : แถว Y-open แถวแรก (แม้ยังไม่ได้กดแก้) หรือแถวแรกที่ถูกแก้ แล้วแต่อันไหนก่อน
      const a = S.cls.findIndex(c => c === E.CLASS.YOPEN), b = S.mask.findIndex(m => m === 1);
      start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    } else start = ds.tmin.findIndex(t => t >= S.pfpStart);
    // ไม่พบแถวที่ถูกแก้ (เช่นไฟล์ช่วงปกติทั้งไฟล์) -> นับทุกแถวเป็นช่วง "ก่อนพัง" แทนที่จะปล่อยการ์ดว่าง ; ใส่เวลาเองเพื่อแบ่ง 3 ช่วง
    const noFail = S.pfpStart == null && start < 0;
    if (start < 0) start = ds.n;
    $('pfpStart').value = noFail ? '' : E.fmtMin(ds.tmin[Math.min(start, ds.n - 1)]).replace(' ', 'T');
    $('pfpNote').textContent = noFail ? 'ไม่พบแถว Y-open — นับทุกแถวเป็นช่วง "ก่อนพัง" ; ระบุเวลาที่เริ่มพังเองเพื่อแบ่ง 3 ช่วง'
      : (S.pfpStart == null ? 'อัตโนมัติ (แถว Y-open แถวแรก)' : 'กำหนดเอง')
        + (S.mask.some(m => m === 1) ? '' : ' · ยังไม่ได้กด "แก้ Y-open" ช่วง 3 จึงเท่ากับช่วง 2');
    const wcfg = S.pfpWiring ? S.cfg : undefined;   // รวมสมมติฐานการต่อสายจากภาพ 1.2 (ใช้กับทุกช่วง) ; ปิด = ตามที่บันทึก
    const presetName = $('presetSelect').selectedOptions[0].textContent;
    $('pfpWiringNote').textContent = S.pfpWiring
      ? (S.preset === 'orig' ? `ตอนนี้ preset = "ค่าเดิม" จึงไม่มีผล (เลือก preset ในภาพ 1.2)` : `ใช้กับทุกช่วง : ${presetName}`)
      : 'ปิดอยู่ : ทุกช่วงใช้การต่อสายตามที่บันทึก (หลังแก้ = แก้แรงดัน Y-open อย่างเดียว)';
    // ช่วงอ้างอิง "ก่อนพัง" : กรองเฉพาะแถวก่อนจุดพังตามวันของเวลาเริ่มช่วง ; ช่องว่าง = ไม่จำกัดด้านนั้น
    const days = E.dayFilter(ds, S.pfpDay), inRef = i => (!S.refFrom || ds.dayKey[i] >= S.refFrom) && (!S.refTo || ds.dayKey[i] <= S.refTo);
    const incl = i => (i >= start || inRef(i)) && (!days || days(i));
    const r = S.pfp = E.pfByPhase(ds, S.rec, S.cor0, start, incl, wcfg);
    r.ref = { from: S.refFrom, to: S.refTo };
    $('pfpRefNote').textContent = r.pre.n ? `ช่วงก่อนพังที่ใช้ : ${ds.dayKey[r.pre.first]} ถึง ${ds.dayKey[r.pre.last]}` : '⚠ ไม่มีแถวก่อนพังในช่วงที่เลือก';
    $('pfpReportNote').textContent = ''; $('pfpReportText').hidden = true;
    S.pfpTrend = { start, include: days, cfg: wcfg };
    r.mode = S.pfpDay;
    // กราฟ 2 สูตร (PF_avg + ควอดแรนต์ / cos มุม) คำนวณคู่กัน ไม่ขึ้นกับสูตรที่เลือก
    S.pfpBoth = { pfavg: E.pfByPhaseEst(ds, 'pfavg', S.iMode, S.mask, S.corr, S.healthy, start, incl, wcfg),
                  angle: E.pfByPhaseEst(ds, 'angle', S.iMode, S.mask, S.corr, S.healthy, start, incl, wcfg) };
    $('pfpGridAvg').hidden = !ds.hasPFavg;         // ไม่มี PF_avg -> สองสูตรเท่ากัน แสดงแถวเดียว
    const f = v => (isFinite(v) ? v.toFixed(3) : '-');
    const note = [];
    const miss = E.uncoveredHolidayYears(ds);
    if (S.pfpDay !== 'all') {
      const empty = PFP_SETS.filter(([k]) => !r[k].n).map(([, name]) => name);
      if (empty.length) note.push(`ช่วง ${empty.join(', ')} ไม่มีแถวใน${PFP_DAY_NAME[S.pfpDay]}`);
    }
    if (S.pfpDay !== 'all' && miss.length) note.push(`ไม่มีรายการวันหยุดนักขัตฤกษ์ของปี ${miss.join(', ')} — นับเฉพาะเสาร์–อาทิตย์เป็นวันหยุด`);
    $('pfpDayNote').textContent = note.length ? '⚠ ' + note.join(' ; ') : 'วันหยุด = เสาร์–อาทิตย์ + วันหยุดตามรายการ OFF Peak';
    $('pfpDayNote').style.color = note.length ? 'var(--warn)' : '';
    let h = '<thead><tr><th class="l" rowspan="2">ช่วง</th><th rowspan="2">แถว</th><th rowspan="2">วัน</th><th class="grp" colspan="2">R (PF1)</th><th class="grp" colspan="2">B (PF3)</th><th class="grp" colspan="2">PF_avg ที่รายงาน</th></tr>'
      + '<tr><th>เฉลี่ยรายแถว</th><th>ถ่วงน้ำหนัก</th><th>เฉลี่ยรายแถว</th><th>ถ่วงน้ำหนัก</th><th>R</th><th>B</th></tr></thead><tbody>';
    for (const [k, name] of PFP_SETS) {
      const o = r[k];
      h += `<tr><td>${name}</td><td>${o.n.toLocaleString()}</td><td>${o.days.toLocaleString()}</td><td>${f(o.R.s / o.n)}</td><td>${f(o.R.P / o.R.S)}</td><td>${f(o.B.s / o.n)}</td><td>${f(o.B.P / o.B.S)}</td>`
        + (o.rep.n ? `<td>${f(o.rep.R / o.rep.n)}</td><td>${f(o.rep.B / o.rep.n)}</td>` : '<td>-</td><td>-</td>') + '</tr>';
    }
    $('pfpTable').innerHTML = h + '</tbody>';
    let t = '<thead><tr><th>ชั่วโมง</th><th class="grp" colspan="3">R (PF1)</th><th class="grp" colspan="3">B (PF3)</th><th>แถว ก่อน/หลัง</th></tr><tr><th></th>'
      + ['ก่อนพัง', 'หลังพังดิบ', 'หลังพังแก้แล้ว'].map(x => `<th>${x}</th>`).join('').repeat(2) + '<th></th></tr></thead><tbody>';
    for (let hr = 0; hr < 24; hr++) {
      const hv = (k, ph) => r[k].h[hr].n ? f(r[k].h[hr][ph] / r[k].h[hr].n) : '-';
      t += `<tr><td>${String(hr).padStart(2, '0')}:00</td>` + ['R', 'B'].map(ph => ['pre', 'raw', 'fix'].map(k => `<td>${hv(k, ph)}</td>`).join('')).join('') + `<td>${r.pre.h[hr].n}/${r.raw.h[hr].n}</td></tr>`;
    }
    $('pfpHourTable').innerHTML = t + '</tbody>';
    drawPfPhaseCharts();
    buildPfTrend();
  }
  const dayNum = k => Date.parse(k + 'T00:00:00Z') / 86400000;
  // ============================================================ กราฟตามเวลาตลอดไฟล์ (เลื่อน / ซูม / คลิก) ใช้ร่วมกันระหว่าง PF และ kW/kVAR
  const fullWin = () => [dayNum(S.ds.dayKeys[0]) * 1440, (dayNum(S.ds.dayKeys[S.ds.dayKeys.length - 1]) + 1) * 1440];
  // plots() คืน [{cv, pts:[{x (นาที), v:[...]}], gap, series:[{k (ดัชนีใน v), name, color, dash}], range: [lo, hi] | null = อัตโนมัติ, marks:[{x, color}]}]
  function timeChart({ plots, pan, zoomIn, zoomOut, all, onPick }) {
    const PL = 46, PR = 10;
    const api = { win: null };                              // null = ทั้งไฟล์
    const win = () => api.win || fullWin();
    const setWin = (a, span) => {                           // กว้างอย่างน้อย 1 วัน และไม่เกินข้อมูลทั้งไฟล์
      const [lo, hi] = fullWin();
      span = Math.max(1440, Math.min(hi - lo, span));
      a = Math.max(lo, Math.min(hi - span, a));
      api.win = span >= hi - lo ? null : [a, a + span];
      api.draw();
    };
    const zoom = (factor, at) => {                          // at = ตำแหน่งที่ตรึงไว้ (0–1 ของความกว้างกราฟ)
      const [a, b] = win(), span = Math.max(1440, (b - a) * factor);
      setWin(a + (b - a) * at - span * at, span);
    };
    const fracAt = (cv, clientX) => { const r = cv.getBoundingClientRect(); return (clientX - r.left - PL) / (r.width - PL - PR); };
    api.draw = () => {
      if (!S.ds) return;
      const [a, b] = win(), [lo, hi] = fullWin();
      $(pan).disabled = !api.win;
      $(pan).value = api.win ? Math.round((a - lo) / (hi - lo - (b - a)) * 1000) : 0;
      plots().forEach(p => drawPlot(p, a, b));
    };
    function drawPlot({ cv, pts: all_, gap, series, range, marks }, a, b) {
      const ctx = cv.getContext('2d'), w = cv.clientWidth, h = 260, dpr = window.devicePixelRatio || 1;
      cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      const pts = all_.filter((p, k) => (p.x >= a || (all_[k + 1] && all_[k + 1].x >= a)) && (p.x <= b || (all_[k - 1] && all_[k - 1].x <= b)));
      let yMin = range ? range[0] : 0, yMax = range ? range[1] : 0;
      if (!range) {                                         // สเกลตั้งตามข้อมูลที่มองเห็น (รวม 0 เสมอ)
        for (const p of pts) for (const s of series) { const v = p.v[s.k]; if (v < yMin) yMin = v; if (v > yMax) yMax = v; }
        const pad = (yMax - yMin || 1) * 0.06; if (yMin < 0) yMin -= pad; yMax += pad;
      }
      const padT = 18, plotH = h - padT - 24, pw = w - PL - PR;
      const px = m => PL + pw * (m - a) / (b - a), py = v => padT + plotH * (1 - (v - yMin) / (yMax - yMin));
      ctx.lineWidth = 1; ctx.font = '10px monospace';
      const grid = v => {
        ctx.strokeStyle = v === 0 ? '#3a4552' : '#243040'; ctx.beginPath(); ctx.moveTo(PL, py(v)); ctx.lineTo(w - PR, py(v)); ctx.stroke();
        ctx.fillStyle = '#5a6774'; ctx.fillText(range ? v.toFixed(1) : fmtTick(v, yMax - yMin), 4, py(v) + 3);
      };
      if (range) for (let v = yMin; v <= yMax + 0.001; v += 0.5) grid(v);
      else { const step = E.niceCeiling((yMax - yMin) / 4); for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) grid(v); }
      // ป้ายแกนเวลา : ระยะห่างเป็นเดือน / วัน / ชั่วโมง ตามความกว้างที่มองเห็น
      const span = (b - a) / 1440;
      const stepMin = [60, 180, 360, 720, 1440, 2880, 10080, 20160, 43830, 87660, 175320].find(s => s / (b - a) * pw >= 80) || 525960;
      const label = m => { const s = E.fmtMin(m); return span > 120 ? s.slice(0, 7) : stepMin >= 1440 ? s.slice(5, 10) : s.slice(5, 16); };
      ctx.fillStyle = '#5a6774';
      for (let m = Math.ceil(a / stepMin) * stepMin; m <= b; m += stepMin) ctx.fillText(label(m), Math.min(px(m), w - 66), h - 6);

      ctx.save(); ctx.beginPath(); ctx.rect(PL, padT - 2, pw, plotH + 4); ctx.clip();
      const dense = pts.length > pw * 2;                    // จุดแน่นกว่าพิกเซล -> วาดช่วง ต่ำสุด–สูงสุด ของแต่ละพิกเซล
      for (const s of series) {
        ctx.strokeStyle = ctx.fillStyle = s.color; ctx.lineWidth = dense ? 1 : 1.5; ctx.setLineDash(dense ? [] : s.dash); ctx.beginPath();
        if (dense) {
          let col = null, mn = 0, mx = 0;
          const flush = () => { if (col !== null) { ctx.moveTo(col + 0.5, py(mx)); ctx.lineTo(col + 0.5, py(mn) + 1); } };
          for (const p of pts) {
            const v = p.v[s.k];
            if (!isFinite(v)) continue;
            const x = Math.floor(px(p.x));
            if (x !== col) { flush(); col = x; mn = mx = v; } else { mn = Math.min(mn, v); mx = Math.max(mx, v); }
          }
          flush();
        } else {
          let prev = null;
          for (const p of pts) {
            const v = p.v[s.k];
            if (!isFinite(v)) { prev = null; continue; }
            if (prev !== null && p.x - prev <= gap) ctx.lineTo(px(p.x), py(v));
            else { ctx.moveTo(px(p.x), py(v)); ctx.fillRect(px(p.x) - 1, py(v) - 1, 2, 2); }
            prev = p.x;
          }
        }
        ctx.stroke(); ctx.setLineDash([]);
      }
      for (const m of marks) { ctx.strokeStyle = m.color; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px(m.x), padT); ctx.lineTo(px(m.x), padT + plotH); ctx.stroke(); }
      ctx.restore();
      let lx = PL;
      for (const s of series) {
        if (!all_.some(p => isFinite(p.v[s.k]))) continue;
        ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.setLineDash(s.dash); ctx.beginPath(); ctx.moveTo(lx, 7); ctx.lineTo(lx + 16, 7); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#8b98a5'; ctx.fillText(s.name, lx + 20, 11);
        lx += ctx.measureText(s.name).width + 36;
      }
    }
    // ลาก = เลื่อน ; คลิก (ไม่ลาก) = เลือกจุดที่ใกล้ที่สุด ; Ctrl + ล้อเมาส์ = ซูม (ล้อปกติยังเลื่อนหน้าเว็บ)
    api.bind = cv => {
      let drag = null;
      cv.addEventListener('pointerdown', e => {
        if (!S.ds || e.button !== 0) return;
        drag = { x: e.clientX, win: win(), moved: false };
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.x, [a, b] = drag.win;
        if (Math.abs(dx) > 4) drag.moved = true;
        if (drag.moved) setWin(a - dx / (cv.clientWidth - PL - PR) * (b - a), b - a);
      });
      cv.addEventListener('pointerup', e => {
        if (drag && !drag.moved) { const [a, b] = win(); onPick(a + (b - a) * fracAt(cv, e.clientX), cv); }
        drag = null;
      });
      cv.addEventListener('pointercancel', () => { drag = null; });
      cv.addEventListener('wheel', e => {
        if (!S.ds || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        zoom(e.deltaY < 0 ? 0.8 : 1.25, Math.max(0, Math.min(1, fracAt(cv, e.clientX))));
      }, { passive: false });
    };
    $(zoomIn).addEventListener('click', () => S.ds && zoom(0.5, 0.5));
    $(zoomOut).addEventListener('click', () => S.ds && zoom(2, 0.5));
    $(all).addEventListener('click', () => { if (!S.ds) return; api.win = null; api.draw(); });
    $(pan).addEventListener('input', () => {
      if (!S.ds) return;
      const [a, b] = win(), [lo, hi] = fullWin();
      setWin(lo + (hi - lo - (b - a)) * $(pan).value / 1000, b - a);
    });
    return api;
  }
  const nearest = (pts, x) => pts.reduce((m, q) => (Math.abs(q.x - x) < Math.abs(m.x - x) ? q : m));

  // เตรียมจุดของกราฟ : x = นาที (รายวัน = กลางวันของวันนั้น) , v = [PF1, PF3, PF1 แก้, PF3 แก้]
  function buildPfTrend() {
    const t = S.pfpTrend, ds = S.ds;
    if (!t) return;
    const view = $('trendView').value, mean = $('trendAgg').value === 'mean';
    const est = ds.hasPFavg ? (S.trendEst || ds.est) : 'angle';
    $('trendEst').value = est; $('trendEst').disabled = !ds.hasPFavg;
    $('trendAgg').disabled = view === 'row';
    const s = est === ds.est ? { ds, rec: S.rec, cor: S.cor0 } : E.pfSourcesEst(ds, est, S.iMode, S.mask, S.corr, S.healthy);
    const fixed = S.mask.some(m => m === 1);
    const vals = (raw, fix) => [raw.R, raw.B, fixed && fix ? fix.R : NaN, fixed && fix ? fix.B : NaN];
    if (view === 'row') {
      t.gap = ds.intervalMin * 1.5;
      t.pts = E.pfRows(s.ds, s.rec, s.cor, t.start, t.include, t.cfg).map(p => ({ x: ds.tmin[p.i], i: p.i, v: vals(p.raw, p.fix) }));
    } else {
      t.gap = 1440;
      t.pts = E.pfDaily(s.ds, s.rec, s.cor, t.start, t.include, t.cfg).map(d => ({ x: dayNum(d.key) * 1440 + 720, key: d.key, v: mean ? vals(d.rawMean, d.fixMean) : vals(d.raw, d.fix) }));
    }
    $('pfpTrendNote').textContent = fixed ? '' : 'ยังไม่ได้แก้ Y-open : จึงไม่มีเส้นประ (กดปุ่ม "แก้ Y-open" ด้านบน)';
    pfChart.draw();
  }
  const PF_SERIES = [['PF1 บันทึก', '#ff5d5d', []], ['PF3 บันทึก', '#4fd67a', []], ['PF1 แก้แล้ว', '#ffb454', [5, 3]], ['PF3 แก้แล้ว', '#5aa9ff', [5, 3]]]
    .map(([name, color, dash], k) => ({ k, name, color, dash }));
  const pfChart = timeChart({
    pan: 'trendPan', zoomIn: 'trendIn', zoomOut: 'trendOut', all: 'trendAll',
    plots: () => {
      const t = S.pfpTrend, ds = S.ds;
      if (!t || !t.pts) return [];
      const marks = [{ x: ds.tmin[S.idx], color: '#8b98a5' }];
      if (t.start < ds.n) marks.unshift({ x: ds.tmin[t.start], color: '#ffffff' });
      return [{ cv: $('pfpTrend'), pts: t.pts, gap: t.gap, series: PF_SERIES, range: [-1, 1], marks }];
    },
    // คลิก -> ภาพเวกเตอร์ไปเวลานั้น (รายวัน = เวลาเดียวกับแถวปัจจุบันของวันนั้น)
    onPick: x => {
      const t = S.pfpTrend;
      if (!t.pts.length) return;
      const p = nearest(t.pts, x);
      let best = p.i;
      if (best == null) {
        const r = S.dayRanges.find(d => d.key === p.key), at = S.ds.xmin[S.idx];
        best = r.start;
        for (let i = r.start; i <= r.end; i++) if (Math.abs(S.ds.xmin[i] - at) < Math.abs(S.ds.xmin[best] - at)) best = i;
      }
      render(best); pfChart.draw();
      $('pfpTrendNote').textContent = `ภาพเวกเตอร์ด้านบนแสดง ${S.ds.tstr[best]}`;
    },
  });
  pfChart.bind($('pfpTrend'));
  ['trendView', 'trendAgg'].forEach(id => $(id).addEventListener('change', () => S.ds && buildPfTrend()));
  $('trendEst').addEventListener('change', () => { if (!S.ds) return; S.trendEst = $('trendEst').value; buildPfTrend(); });

  // ข้อความรายงาน : วันที่, V1, V3, PF1, PF3 ของ 3 ช่วง ตามการตั้งค่าปัจจุบันของการ์ด
  function reportText() {
    const r = S.pfp, ds = S.ds;
    const lines = [`ค่า PF แต่ละเฟส${S.meter ? ' มิเตอร์ ' + S.meter : ''}`];
    const names = { pre: 'ก่อนพัง', raw: 'หลังพัง (ค่าที่บันทึก)', fix: 'หลังพัง (แก้แรงดันแล้ว)' };
    PFP_SETS.forEach(([k], n) => {
      const o = r[k];
      if (!o.n) { lines.push(`${n + 1}) ${names[k]}: ไม่มีข้อมูล`); return; }
      const when = k === 'pre' ? `${ds.dayKey[o.first]} ถึง ${ds.dayKey[o.last]}` : `${ds.tstr[o.first]} ถึง ${ds.tstr[o.last]}`;
      lines.push(`${n + 1}) ${names[k]} ${when} (${o.days.toLocaleString()} วัน, ${o.n.toLocaleString()} แถว): ` +
        `V1 ${fmt(o.v1 / o.n)} V, V3 ${fmt(o.v3 / o.n)} V, PF1 ${fmt(o.R.s / o.n, 3)}, PF3 ${fmt(o.B.s / o.n, 3)} (เฉลี่ยรายแถว) ; ` +
        `ถ่วงน้ำหนัก ΣP/ΣS: PF1 ${fmt(o.R.P / o.R.S, 3)}, PF3 ${fmt(o.B.P / o.B.S, 3)}`);
    });
    lines.push(`หมายเหตุ: V1, V3 เป็นค่าเฉลี่ยแรงดันทุติยภูมิ ; PF คิดเครื่องหมายตามควอดแรนต์ (${ds.est === 'pfavg' ? 'ขนาดจาก PF*_avg' : 'จากมุมขณะวัด'}) ; ` +
      `วันที่นับ: ${PFP_DAY_NAME[S.pfpDay]} ; การต่อสาย: ${S.pfpWiring ? $('presetSelect').selectedOptions[0].textContent : 'ตามที่บันทึก'}` +
      (S.mask.some(m => m === 1) ? '' : ' ; ยังไม่ได้แก้ Y-open ข้อ 3 จึงเท่ากับข้อ 2'));
    return lines.join('\n');
  }
  $('pfpReport').addEventListener('click', async () => {
    if (!S.ds || !S.pfp) return;
    const box = $('pfpReportText');
    box.value = reportText(); box.hidden = false;
    try { await navigator.clipboard.writeText(box.value); $('pfpReportNote').textContent = 'คัดลอกแล้ว'; }
    catch (e) { box.select(); $('pfpReportNote').textContent = 'คัดลอกอัตโนมัติไม่ได้ — กด Ctrl+C จากกล่องด้านล่าง'; }
  });
  ['pfpRefFrom', 'pfpRefTo'].forEach(id => $(id).addEventListener('change', () => {
    S.refFrom = $('pfpRefFrom').value; S.refTo = $('pfpRefTo').value;
    if (S.ds) renderPfPhases();
  }));
  $('pfpRefClear').addEventListener('click', () => {
    S.refFrom = S.refTo = $('pfpRefFrom').value = $('pfpRefTo').value = '';
    if (S.ds) renderPfPhases();
  });
  function drawPfPhaseCharts() {
    const both = S.pfpBoth;
    if (!both) return;
    const targets = [['pfpChartR', 'pfavg', 'R'], ['pfpChartB', 'pfavg', 'B'], ['pfpChartR2', 'angle', 'R'], ['pfpChartB2', 'angle', 'B']];
    for (const [id, est, ph] of targets) {
      const r = both[est], rows = [];
      for (let hr = 0; hr < 24; hr++) {
        const row = { hour: hr }; let any = false;
        for (const [k] of PFP_SETS) { const H = r[k].h[hr]; row[k] = H.n ? H[ph] / H.n : NaN; any = any || H.n > 0; }
        if (any) rows.push(row);
      }
      hourlyPfChart($(id), rows, PFP_SETS.map(([k, name, color, dash]) => ({ k, color, dash, label: name })));
    }
  }
  $('pfpStart').addEventListener('change', () => {
    const m = E.parseTime($('pfpStart').value);
    if (!S.ds || !isFinite(m)) return;
    S.pfpStart = m; renderPfPhases();
  });
  document.querySelectorAll('input[name="pfpDay"]').forEach(el => el.addEventListener('change', () => {
    if (!el.checked) return;
    S.pfpDay = el.value;
    if (S.ds) renderPfPhases();
  }));
  $('pfpWiring').addEventListener('change', e => { S.pfpWiring = e.target.checked; if (S.ds) renderPfPhases(); });
  $('pfpAuto').addEventListener('click', () => { S.pfpStart = null; if (S.ds) renderPfPhases(); });
  $('pfpCsv').addEventListener('click', () => {
    const r = S.pfp;
    if (!r) return;
    const rows = [];
    for (let hr = 0; hr < 24; hr++) {
      const g = (k, ph) => r[k].h[hr].n ? r[k].h[hr][ph] / r[k].h[hr].n : '';
      const ga = (k, ph) => { const H = S.pfpBoth && S.pfpBoth.angle[k].h[hr]; return H && H.n ? H[ph] / H.n : ''; };
      rows.push([hr, g('pre', 'R'), g('raw', 'R'), g('fix', 'R'), g('pre', 'B'), g('raw', 'B'), g('fix', 'B'), r.pre.h[hr].n, r.raw.h[hr].n,
        ga('pre', 'R'), ga('raw', 'R'), ga('fix', 'R'), ga('pre', 'B'), ga('raw', 'B'), ga('fix', 'B')]);
    }
    rows.push([]);
    for (const [k, name] of PFP_SETS) {
      const o = r[k];
      rows.push([name, 'R เฉลี่ยรายแถว', o.R.s / o.n, 'R ถ่วงน้ำหนัก', o.R.P / o.R.S, 'B เฉลี่ยรายแถว', o.B.s / o.n, 'B ถ่วงน้ำหนัก', o.B.P / o.B.S, o.n, o.days]);
    }
    const dayName = PFP_DAY_NAME[r.mode || 'all'], wiringName = S.pfpWiring ? $('presetSelect').selectedOptions[0].textContent : 'ตามที่บันทึก';
    download(`${baseName()}_pf_by_phase_${r.mode || 'all'}.csv`, E.toCsv(['ชั่วโมง', 'R_ก่อนพัง', 'R_หลังพังดิบ', 'R_หลังพังแก้แล้ว', 'B_ก่อนพัง', 'B_หลังพังดิบ', 'B_หลังพังแก้แล้ว', 'n_ก่อน', 'n_หลัง',
      'cosมุม_R_ก่อนพัง', 'cosมุม_R_หลังพังดิบ', 'cosมุม_R_หลังพังแก้แล้ว', 'cosมุม_B_ก่อนพัง', 'cosมุม_B_หลังพังดิบ', 'cosมุม_B_หลังพังแก้แล้ว', 'วันที่นับ', 'การต่อสาย'],
      rows.map((row, i) => (i < 24 ? row.concat([dayName, wiringName]) : row))));
  });

  // ============================================================ สรุปพลังงาน
  function renderEnergy() {
    const ds = S.ds, gran = $('aggGran').value, split = $('aggSplit').checked;
    const agg = E.aggregate(ds, S.recP, S.corP, S.mask, gran);
    const sgn = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    let head1 = `<tr><th class="l" rowspan="2">${gran === 'month' ? 'เดือน' : 'วัน'}</th><th rowspan="2">แถว</th><th rowspan="2">แก้แรงดัน</th>`;
    const grp = label => {
      const sub = split ? ['kWh+', 'kWh−', 'kWh สุทธิ', 'kVARh+', 'kVARh−', 'kVARh สุทธิ', 'kW สูงสุด', 'kVAR สูงสุด'] : ['kWh สุทธิ', 'kVARh สุทธิ', 'kW สูงสุด', 'kVAR สูงสุด'];
      head1 += `<th class="grp" colspan="${sub.length}">${label}</th>`;
      return sub;
    };
    const subRec = grp('บันทึกเดิม'), subCor = grp('หลังแก้ไข');
    head1 += `<th class="grp" colspan="3">ผลต่าง (หลัง − เดิม)</th></tr>`;
    let head2 = '<tr>' + subRec.concat(subCor, ['Δ kWh', 'Δ kVARh', 'Δ kWh %']).map(s => `<th>${s}</th>`).join('') + '</tr>';
    const scen = s => split
      ? [s.kwhPos, s.kwhNeg, E.netKwh(s), s.kvarhPos, s.kvarhNeg, E.netKvarh(s), s.pmax, s.qmax]
      : [E.netKwh(s), E.netKvarh(s), s.pmax, s.qmax];
    const row = (a, cls) => {
      const dk = E.netKwh(a.cor) - E.netKwh(a.rec), dq = E.netKvarh(a.cor) - E.netKvarh(a.rec);
      const pct = Math.abs(E.netKwh(a.rec)) > 1e-9 ? dk / Math.abs(E.netKwh(a.rec)) * 100 : NaN;
      return `<tr class="${cls || ''}"><td>${esc(a.key)}</td><td>${a.n.toLocaleString()}</td><td>${a.nFixed.toLocaleString()}</td>` +
        scen(a.rec).concat(scen(a.cor)).map(v => `<td>${fmt(v, 1)}</td>`).join('') +
        `<td class="${sgn(dk)}">${fmt(dk, 1)}</td><td class="${sgn(dq)}">${fmt(dq, 1)}</td><td class="${sgn(dk)}">${isFinite(pct) ? fmt(pct, 1) + '%' : '-'}</td></tr>`;
    };
    $('aggTable').innerHTML = '<thead>' + head1 + head2 + '</thead><tbody>' + agg.rows.map(a => row(a)).join('') + row(agg.total, 'total') + '</tbody>';
    S.agg = agg;
  }
  $('aggGran').addEventListener('change', () => S.ds && renderEnergy());
  $('aggSplit').addEventListener('change', () => S.ds && renderEnergy());
  const baseName = () => (S.meter || (S.raw ? S.raw.name.replace(/\.[^.]+$/, '') : 'meter'));
  $('dlSummary').addEventListener('click', () => {
    if (!S.ds) return;
    const gran = $('aggGran').value;
    download(`${baseName()}_energy_${gran}.csv`, E.summaryCsv(S.agg, gran));
  });
  $('dlInterval').addEventListener('click', () => {
    if (!S.ds) return;
    download(`${baseName()}_interval_corrected.csv`, E.intervalCsv(S.ds, S.cls, S.mask, S.recP, S.corP, S.cor0));
  });

  // ============================================================ PF รายชั่วโมง
  function hourlyAverages() {
    const ds = S.ds, from = $('statFrom').value, to = $('statTo').value, sums = {};
    let used = 0;
    for (let i = 0; i < ds.n; i++) {
      const day = ds.dayKey[i];
      if (day < from || day > to) continue;
      const d = S.rec[i];
      if (!(d.v1m > 0 && d.v3m > 0 && d.i1m > 0 && d.i3m > 0)) continue;
      const hour = parseInt(ds.tstr[i].slice(11, 13), 10);
      const s = sums[hour] || (sums[hour] = { n: 0, pfR: 0, pfB: 0, hpfR: 0, hpfB: 0 });
      s.n++; used++;
      s.pfR += ds.hasPF ? ds.pf1[i] : S.recP[i].R.pf; s.pfB += ds.hasPF ? ds.pf3[i] : S.recP[i].B.pf;
      s.hpfR += S.corP[i].R.pf; s.hpfB += S.corP[i].B.pf;
    }
    $('statCount').textContent = `ใช้ ${used.toLocaleString()} จาก ${ds.n.toLocaleString()} แถว`;
    const out = [];
    for (let hr = 0; hr < 24; hr++) { const s = sums[hr]; if (s) out.push({ hour: hr, pfR: s.pfR / s.n, pfB: s.pfB / s.n, hpfR: s.hpfR / s.n, hpfB: s.hpfB / s.n }); }
    return out;
  }
  // กราฟเส้นรายชั่วโมง (แกน y = PF −1…+1) ; series = [{k, color, dash, label}], rows = [{hour, ...ค่าตาม k}]
  function hourlyPfChart(cv, rows, series) {
    const ctx = cv.getContext('2d'), w = cv.clientWidth, h = 240, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const padL = 40, padR = 10, padT = 18, padB = 24, plotW = w - padL - padR, plotH = h - padT - padB, n = rows.length;
    const yPix = v => padT + plotH * (1 - (v + 1) / 2), xPix = i => padL + plotW * (i / (n - 1 || 1));
    ctx.strokeStyle = '#243040'; ctx.lineWidth = 1;
    for (let v = -1; v <= 1.001; v += 0.5) {
      const y = yPix(v); ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = '#5a6774'; ctx.font = '10px monospace'; ctx.fillText(v.toFixed(1), 6, y + 3);
    }
    ctx.beginPath(); ctx.moveTo(padL, yPix(0)); ctx.lineTo(w - padR, yPix(0)); ctx.strokeStyle = '#3a4552'; ctx.stroke();
    series.forEach(s => {
      ctx.beginPath(); ctx.setLineDash(s.dash); ctx.strokeStyle = s.color; ctx.lineWidth = 2;
      rows.forEach((r, i) => { const x = xPix(i), y = yPix(r[s.k]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke(); ctx.setLineDash([]);
    });
    ctx.fillStyle = '#5a6774'; ctx.font = '9px monospace';
    rows.forEach((r, i) => { if (i % 2 === 0) ctx.fillText(r.hour + 'h', xPix(i) - 6, h - 6); });
    let lx = padL;
    series.forEach(s => {
      ctx.fillStyle = s.color; ctx.fillRect(lx, 5, 10, 3);
      ctx.fillStyle = '#8b98a5'; ctx.font = '10px monospace'; ctx.fillText(s.label, lx + 14, 11);
      lx += ctx.measureText(s.label).width + 34;
    });
  }
  function drawEvChart() {
    if (!S.ds) return;
    hourlyPfChart($('evChart'), hourlyAverages(), [
      { k: 'pfR', color: '#ff5d5d', dash: [], label: 'PF R บันทึกเดิม' }, { k: 'pfB', color: '#ffb454', dash: [], label: 'PF B บันทึกเดิม' },
      { k: 'hpfR', color: '#4fc3f7', dash: [4, 3], label: 'PF R หลังแก้ไข' }, { k: 'hpfB', color: '#4fd67a', dash: [4, 3], label: 'PF B หลังแก้ไข' }]);
  }

  // ============================================================ เทียบ PF จากมุม กับ PF ที่มิเตอร์รายงาน
  const hourOf = i => parseInt(S.ds.tstr[i].slice(11, 13), 10);
  function renderPfCompare() {
    const ds = S.ds, C = E.CLASS;
    const groups = [
      ['ปกติ ทั้งหมด', i => S.cls[i] === C.OK], ['ปกติ กลางคืน 00–05', i => S.cls[i] === C.OK && hourOf(i) <= 5],
      ['ปกติ กลางวัน 08–16', i => S.cls[i] === C.OK && hourOf(i) >= 8 && hourOf(i) <= 16], ['ปกติ เย็น 18–23', i => S.cls[i] === C.OK && hourOf(i) >= 18],
      ['Y-open ทั้งหมด', i => S.cls[i] === C.YOPEN], ['Y-open กลางคืน 00–05', i => S.cls[i] === C.YOPEN && hourOf(i) <= 5],
      ['Y-open กลางวัน 08–16', i => S.cls[i] === C.YOPEN && hourOf(i) >= 8 && hourOf(i) <= 16],
    ];
    const cell = (x, bad) => x
      ? `<td>${x.rep.toFixed(3)}</td><td>${x.ang.toFixed(3)}</td><td class="${Math.abs(x.bias) > 0.1 ? 'neg' : ''}">${x.bias >= 0 ? '+' : ''}${x.bias.toFixed(3)}</td><td class="${x.mae > 0.1 ? 'neg' : ''}">${x.mae.toFixed(3)}</td><td>${x.corr == null ? '-' : x.corr.toFixed(3)}</td>`
      : '<td colspan="5">-</td>';
    let h = '<thead><tr><th class="l" rowspan="2">กลุ่มแถว</th><th rowspan="2">แถว</th><th class="grp" colspan="5">R: PF1 (รายงาน) vs cos(Angle_L1)</th><th class="grp" colspan="5">B: PF3 (รายงาน) vs cos(Angle_L3)</th><th class="grp" colspan="5">รวม: PF_avg vs PF จากมุม</th></tr><tr>'
      + ['รายงาน', 'จากมุม', 'bias', 'MAE', 'corr'].map(t => `<th>${t}</th>`).join('').repeat(3) + '</tr></thead><tbody>';
    for (const [name, f] of groups) {
      const r = E.pfCompare(ds, f);
      if (!r.n) continue;
      h += `<tr><td>${name}</td><td>${r.n.toLocaleString()}</td>${cell(r.R)}${cell(r.B)}${cell(r.T)}</tr>`;
    }
    $('pfCmpTable').innerHTML = h + '</tbody>';
    drawPfCmpChart();
  }
  function drawPfCmpChart() {
    const ds = S.ds, st = $('cmpState').value, sums = {};
    let used = 0;
    for (let i = 0; i < ds.n; i++) {
      if (!(ds.v1[i] > 0 && ds.v3[i] > 0 && ds.i1avg[i] > 0.05 && ds.i3avg[i] > 0.05)) continue;
      if (st === 'ok' && S.cls[i] !== E.CLASS.OK) continue;
      if (st === 'yopen' && S.cls[i] !== E.CLASS.YOPEN) continue;
      const hr = hourOf(i), a = sums[hr] || (sums[hr] = { n: 0, r: 0, b: 0, ar: 0, ab: 0 });
      a.n++; used++;
      a.r += ds.hasPF ? ds.pf1[i] : NaN; a.b += ds.hasPF ? ds.pf3[i] : NaN;
      a.ar += Math.cos(ds.a1[i] * Math.PI / 180); a.ab += Math.cos(ds.a3[i] * Math.PI / 180);
    }
    $('cmpCount').textContent = `ใช้ ${used.toLocaleString()} แถว`;
    const rows = [];
    for (let hr = 0; hr < 24; hr++) { const a = sums[hr]; if (a) rows.push({ hour: hr, r: a.r / a.n, b: a.b / a.n, ar: a.ar / a.n, ab: a.ab / a.n }); }
    hourlyPfChart($('pfCmpChart'), rows, [
      { k: 'r', color: '#ff5d5d', dash: [], label: 'PF1 รายงาน (R)' }, { k: 'ar', color: '#ff5d5d', dash: [4, 3], label: 'cos(Angle_L1)' },
      { k: 'b', color: '#ffb454', dash: [], label: 'PF3 รายงาน (B)' }, { k: 'ab', color: '#ffb454', dash: [4, 3], label: 'cos(Angle_L3)' }]);
  }
  $('cmpState').addEventListener('change', () => S.ds && drawPfCmpChart());
  ['statFrom', 'statTo'].forEach(id => $(id).addEventListener('change', drawEvChart));
  window.addEventListener('resize', () => { if (S.ds) { buildTimelineBase(); drawTimeline(); renderDayCharts(); drawEvChart(); drawPfCmpChart(); drawPfPhaseCharts(); pfChart.draw(); ovChart.draw(); } });

  // ============================================================ เริ่มต้น
  configToInputs(E.PRESETS.orig); presetSelect.value = 'orig'; corrToInputs();
  window.VectorViewerApp = { S, handleFile };   // เพื่อการทดสอบ
})();
