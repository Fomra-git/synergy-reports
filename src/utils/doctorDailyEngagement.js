// Daily Doctor Engagement report, doctor wise ("doctor_daily_engagement" template type).
//
// Works on ONE or MANY uploaded Excel files (all rows are merged first); the doctor name is the common key.
//   Appointment rows  : doctor + date + treatment (+ check-in / check-out)
//   Unavailability rows: doctor + date + from/to time (+ reason)      -> unavailable time slots
//                        (a row with a date but no from/to time, or a reason containing "leave", is a leave day)
// Engaged time is NOT measured from the clock: every appointment counts the fixed minutes of the treatment category
// its treatment is mapped to. A missed check-in and/or check-out red-flags that day with a note.
// Every doctor gets a sheet with one line per date, followed by a table of the check-in / check-out deviations.
// A Summary sheet compares all doctors.
import ExcelJS from 'exceljs';
import { parseDateKey, parseTimesInMinutes, applyGlobalFilters, formatDateKey, formatMonthKey } from './consultationSchedule.js';

const clean = (s) => String(s ?? '').trim().replace(/^["'\s]+|["'\s]+$/g, '').trim();
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const lc = (s) => String(s ?? '').replace(/[[\]]/g, '').toLowerCase().trim();
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const getVal = (row, col) => {
  if (!col || !row) return '';
  const c = clean(col);
  if (row[c] !== undefined && row[c] !== null) return row[c];
  const n = norm(c);
  const k = Object.keys(row).find(key => norm(key) === n);
  return k !== undefined ? row[k] : '';
};

export const DEFAULT_TREATMENT_DURATIONS = [
  { id: 'td_review', keyword: 'review', minutes: 15 },
  { id: 'td_treatment', keyword: 'treatment', minutes: 15 },
];

const doctorKey = (name) => norm(String(name || '').replace(/^\s*(dr|doctor)\b[.\s]*/i, ''));
const hhmm = (s, fb) => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})/); return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : fb; };
export const fmtClock = (mins) => { const h = Math.floor(mins / 60) % 24; return `${(h % 12) || 12}:${pad(mins % 60)} ${h >= 12 ? 'PM' : 'AM'}`; };
const fmtHM = (mins) => `${Math.floor(Math.round(mins) / 60)}:${pad(Math.round(mins) % 60)}`;

function merge(intervals) {
  const sorted = intervals.filter(i => i[1] > i[0]).sort((a, b) => a[0] - b[0]);
  const out = [];
  sorted.forEach(([s, e]) => { const l = out[out.length - 1]; if (l && s <= l[1]) l[1] = Math.max(l[1], e); else out.push([s, e]); });
  return out;
}
const total = (iv) => iv.reduce((n, [s, e]) => n + (e - s), 0);
const clip = (iv, lo, hi) => iv.map(([s, e]) => [Math.max(s, lo), Math.min(e, hi)]).filter(([s, e]) => e > s);

// Unavailable slots for display: overlapping or touching slots are joined only when the reason is the same.
function labelSlots(slots, lo, hi) {
  const out = [];
  slots.map(([s, e, reason]) => [Math.max(s, lo), Math.min(e, hi), reason || '']).filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .forEach(slot => {
      const same = out.find(o => o[2].toLowerCase() === slot[2].toLowerCase() && slot[0] <= o[1]);
      if (same) same[1] = Math.max(same[1], slot[1]); else out.push(slot);
    });
  return out;
}
const slotText = ([a, b, reason]) => `${fmtClock(a)} - ${fmtClock(b)}${reason ? ` (${reason})` : ''}`;

// Check-in / check-out problem of one appointment: { type, text }, or null when both are recorded correctly.
// Without a check-out column in the template, only the check-in can be checked.
function timeDeviation(start, end, hasCheckOutCol) {
  if (start === undefined && end === undefined && hasCheckOutCol) return { type: 'both', text: 'Check-in and check-out not recorded' };
  if (start === undefined) return { type: 'in', text: 'Check-in not recorded' };
  if (end === undefined) return hasCheckOutCol ? { type: 'out', text: 'Check-out not recorded' } : null;
  if (end <= start) return { type: 'invalid', text: 'Check-out is not after check-in' };
  return null;
}
const FLAG_LABELS = { both: 'missed both check-in and check-out', in: 'missed check-in', out: 'missed check-out', invalid: 'check-out not after check-in', nocat: 'not counted - treatment category missing' };
const flagNote = (flags) => Object.keys(FLAG_LABELS).filter(k => flags[k]).map(k => `${flags[k]} appointment(s) ${FLAG_LABELS[k]}`).join('; ');

// The category of a treatment: first the treatments mapped to a category (exact, ignoring case / brackets / spacing),
// then, for categories without mapped treatments, "treatment contains the category name" (longest name first).
const canon = (s) => lc(s).replace(/\s+/g, ' ');
function categoryMatcher(list) {
  const cats = (list || []).filter(t => t.keyword && parseFloat(t.minutes) > 0)
    .map(t => ({ name: String(t.keyword).trim(), keyword: canon(t.keyword), values: (t.values || []).map(canon).filter(Boolean), minutes: parseFloat(t.minutes) }));
  const byKeyword = cats.filter(c => !c.values.length).sort((a, b) => b.keyword.length - a.keyword.length);
  const match = (treatment) => {
    const t = canon(treatment);
    if (!t) return null;
    return cats.find(c => c.values.includes(t)) || byKeyword.find(c => t.includes(c.keyword)) || null;
  };
  return { cats, match };
}

const LEAVE_RE = /leave|absent|holiday|off\b|vacation|sick/i;

const filled = (r, col) => String(getVal(r, col) ?? '').trim() !== '';

// Rows uploaded as the separate unavailability / leave file are tagged "__unavail". Otherwise a row is an
// appointment when it has a check-in time, or, without one, when it still carries appointment details (so a
// missing check-in / check-out is reported as a deviation instead of being read as leave).
function isApptRow(r, template) {
  if (r.__unavail) return false;
  if (parseTimesInMinutes(getVal(r, template.checkInCol)).length) return true;
  if (filled(r, template.unavailFromCol) || filled(r, template.unavailToCol)) return false;
  if (filled(r, template.checkOutCol) || filled(r, template.treatmentCol) || filled(r, template.patientCol)) return true;
  // Separate leave sample: a row with the check-in column and none of the leave-only columns is an appointment.
  const master = new Set((template.masterHeaders || []).map(norm));
  const leaveOnly = new Set((template.unavailHeaders || []).map(norm).filter(h => !master.has(h)));
  if (!leaveOnly.size) return false;
  const keys = Object.keys(r).map(norm);
  return keys.includes(norm(template.checkInCol)) && !keys.some(k => leaveOnly.has(k));
}
const doctorName = (r, template) => {
  const own = isApptRow(r, template) ? '' : String(getVal(r, template.unavailDoctorCol) ?? '').trim();
  return own || String(getVal(r, template.doctorCol) ?? '').trim();
};

// With a separate leave sample, a filter on a column that exists in only one of the two files is applied to
// that file's rows only, so an appointment filter does not drop every leave row (and the other way round).
function filterRows(allRows, template) {
  const unavail = new Set((template.unavailHeaders || []).map(norm));
  if (!unavail.size) return applyGlobalFilters(allRows, template);
  const master = new Set((template.masterHeaders || []).map(norm));
  const filtersFor = (own, other) => ({ ...template, globalFilters: (template.globalFilters || []).filter(f => own.has(norm(f.conditionCol)) || !other.has(norm(f.conditionCol))) });
  const apptTpl = filtersFor(master, unavail), unavTpl = filtersFor(unavail, master);
  return (allRows || []).filter(r => applyGlobalFilters([r], isApptRow(r, template) ? apptTpl : unavTpl).length > 0);
}

export function getDailyDoctorOptions(allRows, template) {
  const rows = filterRows(allRows, template);
  const doctors = new Set();
  const months = new Set();
  const src = template.dateCol || template.checkInCol;
  rows.forEach(r => {
    const d = doctorKey(doctorName(r, template));
    if (!d) return;
    doctors.add(d);
    const dk = parseDateKey(getVal(r, src)) || parseDateKey(getVal(r, template.unavailDateCol));
    if (dk) months.add(dk.slice(0, 7));
  });
  return { doctorCount: doctors.size, months: [...months].sort().reverse() };
}

export function buildDoctorDaily(allRows, template, monthKey) {
  const rows = filterRows(allRows, template);
  const defFrom = hhmm(template.defaultFrom, 9 * 60), defTo = hhmm(template.defaultTo, 18 * 60);
  const shifts = new Map((template.doctorShifts || []).filter(s => s.doctor).map(s => [doctorKey(s.doctor), { from: hhmm(s.from, defFrom), to: hhmm(s.to, defTo) }]));
  const { cats, match } = categoryMatcher(template.treatmentDurations);
  const fallbackDur = Math.max(0, parseInt(template.defaultDurationMin, 10) || 0);
  const unmapped = new Map(); // treatment text -> number of appointments without a category
  const dateSrc = template.dateCol || template.checkInCol;
  const uDateCol = template.unavailDateCol || template.dateCol;

  const docs = new Map(); // key -> { name, days: Map(dk -> {appts[], unav[], flags, leave}), records[] }
  const allDates = [];
  const unavRows = [];
  const branches = new Set();
  const ensure = (name) => {
    const k = doctorKey(name);
    if (!docs.has(k)) docs.set(k, { key: k, name, days: new Map(), records: [], skipped: [] });
    return docs.get(k);
  };
  const emptyDay = () => ({ appts: [], unav: [], flags: {}, leave: false, leaveReason: '', skipped: 0 });
  const dayOf = (doc, dk) => { if (!doc.days.has(dk)) doc.days.set(dk, emptyDay()); return doc.days.get(dk); };

  rows.forEach(r => {
    const name = doctorName(r, template);
    if (!doctorKey(name)) return;
    if (isApptRow(r, template)) {
      const ins = parseTimesInMinutes(getVal(r, template.checkInCol));
      const outs = template.checkOutCol ? parseTimesInMinutes(getVal(r, template.checkOutCol)) : ins.slice(1, 2);
      const dk = parseDateKey(getVal(r, dateSrc)) || (template.dateCol ? null : parseDateKey(getVal(r, template.checkOutCol)));
      if (monthKey && (!dk || dk.slice(0, 7) !== monthKey)) return;
      const start = ins[0];
      const end = outs.length ? outs[outs.length - 1] : undefined;
      // Only appointments inside the doctor's shift count: visits (e.g. house visits) in non-clinical hours are
      // ignored completely, including their check-in / check-out deviations. Rows with no time at all are kept.
      const sh = shifts.get(doctorKey(name)) || { from: defFrom, to: defTo };
      // The shift end is inclusive: a check-out exactly at the shift end counts, anything later is dropped.
      if (start !== undefined && (start < sh.from || start > sh.to)) return;
      if (end !== undefined && (end > sh.to || (start === undefined && end < sh.from))) return;
      const treatment = String(getVal(r, template.treatmentCol) ?? '').replace(/[[\]]/g, '').trim();
      const cat = match(treatment);
      const minutes = cat ? cat.minutes : fallbackDur;
      // Treatments matching no category are skipped (not counted, no deviations) and listed under the report.
      if (!cat && cats.length) {
        const label = treatment || '(blank)'; unmapped.set(label, (unmapped.get(label) || 0) + 1);
        const sdoc = ensure(name);
        sdoc.skipped.push({ dk, start, end, treatment, patient: String(getVal(r, template.patientCol) ?? '').trim() });
        if (dk) { allDates.push(dk); const sd = dayOf(sdoc, dk); sd.skipped++; sd.flags.nocat = (sd.flags.nocat || 0) + 1; }
        return;
      }
      const issue = timeDeviation(start, end, !!template.checkOutCol);
      const doc = ensure(name);
      if (issue) doc.records.push({ dk, start, end, treatment, issue, minutes, category: cat ? cat.name : '', patient: String(getVal(r, template.patientCol) ?? '').trim() });
      // Without a date the appointment cannot be placed on a day; it is only listed as a deviation.
      if (!dk) return;
      allDates.push(dk);
      if (template.branchCol) { const b = String(getVal(r, template.branchCol) ?? '').trim(); if (b) branches.add(b); }
      const day = dayOf(doc, dk);
      day.appts.push({ minutes });
      if (issue) day.flags[issue.type] = (day.flags[issue.type] || 0) + 1;
      return;
    }
    // not an appointment: unavailability / leave row
    if (!uDateCol && !template.unavailFromCol) return;
    const dk = parseDateKey(getVal(r, uDateCol));
    if (!dk || (monthKey && dk.slice(0, 7) !== monthKey)) return;
    const from = parseTimesInMinutes(getVal(r, template.unavailFromCol))[0];
    const to = parseTimesInMinutes(getVal(r, template.unavailToCol))[0];
    const reason = String(getVal(r, template.unavailReasonCol) ?? '').trim();
    unavRows.push({ name, dk, from, to, reason });
  });

  // The appointment data sets the report period, so a leave file covering a longer span does not stretch it.
  const apptDates = [...allDates].sort();
  unavRows.forEach(({ name, dk, from, to, reason }) => {
    if (apptDates.length && (dk < apptDates[0] || dk > apptDates[apptDates.length - 1])) return;
    const day = dayOf(ensure(name), dk);
    allDates.push(dk);
    if (from !== undefined && to !== undefined && to > from && !LEAVE_RE.test(reason)) day.unav.push([from, to, reason]);
    else { day.leave = true; day.leaveReason = reason || 'Leave'; }
  });

  const sorted = [...new Set(allDates)].sort();
  const dates = [];
  if (sorted.length) {
    const [fy, fm, fd] = sorted[0].split('-').map(Number), [ty, tm, td] = sorted[sorted.length - 1].split('-').map(Number);
    for (let t = Date.UTC(fy, fm - 1, fd); t <= Date.UTC(ty, tm - 1, td); t += 86400000) {
      const d = new Date(t);
      dates.push({ dk: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, dow: d.getUTCDay() });
    }
  }

  const autoLeave = template.autoLeave !== false;
  const doctors = [...docs.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })).map(doc => {
    const sh = shifts.get(doc.key) || { from: defFrom, to: defTo };
    const shiftLen = Math.max(0, sh.to - sh.from);
    const T = { present: 0, leave: 0, flagged: 0, appts: 0, engaged: 0, unavail: 0, idle: 0, available: 0 };
    const lines = dates.map(({ dk, dow }) => {
      const day = doc.days.get(dk) || emptyDay();
      const note = flagNote(day.flags);
      if (note) T.flagged++;
      const base = { dk, dow: DOW[dow], shift: `${fmtClock(sh.from)} - ${fmtClock(sh.to)}`, flag: note };
      if (dow === 0) return { ...base, status: 'Weekly off' };
      if (!day.appts.length && !day.skipped && (day.leave || (autoLeave && !day.unav.length))) {
        T.leave++;
        return { ...base, status: 'Leave', note: day.leaveReason || 'No appointments' };
      }
      const unavSlots = labelSlots(day.unav, sh.from, sh.to);
      const unavMin = total(merge(clip(day.unav, sh.from, sh.to)));
      const engaged = day.appts.reduce((n, a) => n + a.minutes, 0);
      const avail = Math.max(0, shiftLen - unavMin);
      const idle = Math.max(0, avail - engaged);
      T.present++; T.appts += day.appts.length; T.engaged += engaged; T.unavail += unavMin; T.idle += idle; T.available += avail;
      return { ...base, status: 'Present', appts: day.appts.length, engaged, unavSlots, unavMin, idle, pct: avail ? engaged / avail : 0 };
    });
    const skipped = doc.skipped.map(rec => ({ ...rec, dow: rec.dk ? DOW[new Date(`${rec.dk}T00:00:00Z`).getUTCDay()] : '' }))
      .sort((a, b) => String(a.dk || '').localeCompare(String(b.dk || '')) || (a.start ?? a.end ?? 1440) - (b.start ?? b.end ?? 1440));
    const deviations = doc.records.map(rec => ({ ...rec, dow: rec.dk ? DOW[new Date(`${rec.dk}T00:00:00Z`).getUTCDay()] : '' }))
      .sort((a, b) => String(a.dk || '').localeCompare(String(b.dk || '')) || (a.start ?? a.end ?? 1440) - (b.start ?? b.end ?? 1440));
    return { key: doc.key, name: doc.name, shift: sh, shiftLen, lines, T, deviations, skipped, pct: T.available ? T.engaged / T.available : 0 };
  });

  return { doctors, dates, monthKey: monthKey || '', label: dates.length ? `${formatDateKey(dates[0].dk)} to ${formatDateKey(dates[dates.length - 1].dk)}` : '', branches: [...branches].sort(), categories: cats, fallbackDur, unmapped: [...unmapped].sort((a, b) => b[1] - a[1]), autoLeave };
}

const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
const pctFill = (p) => (p >= 0.75 ? 'FFC8E6C9' : p >= 0.5 ? 'FFFFF9C4' : 'FFFFCDD2');
const frac = (m) => m / 1440;
const RED = 'FFFFCDD2';

export async function buildDoctorDailyWorkbook(rows, template, monthKey) {
  const rep = buildDoctorDaily(rows, template, monthKey);
  const wb = new ExcelJS.Workbook();
  const title = template.reportTitle || 'Daily Doctor Engagement Report';
  const used = new Set();
  const uname = (n) => { let b = String(n).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Doctor', x = b, i = 2; while (used.has(x.toLowerCase())) x = `${b.slice(0, 26)} ${i++}`; used.add(x.toLowerCase()); return x; };
  const banner = (ws, text, cols, size = 14) => {
    const r = ws.addRow([text]); ws.mergeCells(r.number, 1, r.number, cols); r.height = 26;
    Object.assign(ws.getCell(r.number, 1), { font: { bold: true, size, color: { argb: 'FFFFFFFF' } }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: solid('FF1A237E') });
  };
  const styleHead = (row) => row.eachCell(c => Object.assign(c, { font: { bold: true, size: 9, color: { argb: 'FFFFFFFF' } }, fill: solid('FF2E7D32'), border: thin, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true } }));
  const styleBody = (row) => row.eachCell({ includeEmpty: true }, c => Object.assign(c, { border: thin, font: { size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true } }));
  const sub = rep.label ? `${title}${rep.branches.length ? ' (' + rep.branches.join(', ') + ')' : ''} - ${rep.label}` : title;

  if (!rep.doctors.length) { wb.addWorksheet('Doctor Engagement').addRow(['No data found. Check the column mapping and filters in the template.']); return { buffer: await wb.xlsx.writeBuffer(), report: rep }; }

  // Summary
  const sw = wb.addWorksheet(uname('Summary'), { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  banner(sw, sub, 11);
  sw.addRow([]);
  const sh = sw.addRow(['Doctor', 'Shift', 'Present days', 'Leave days', 'Appointments', 'Engaged (hh:mm)', 'Unavailable (hh:mm)', 'Idle (hh:mm)', 'Engagement %', 'Red-flag days', 'Check-in/out deviations']);
  styleHead(sh); sh.height = 30;
  rep.doctors.forEach(d => {
    const r = sw.addRow([d.name, `${fmtClock(d.shift.from)} - ${fmtClock(d.shift.to)}`, d.T.present, d.T.leave, d.T.appts, frac(d.T.engaged), frac(d.T.unavail), frac(d.T.idle), d.pct, d.T.flagged, d.deviations.length]);
    styleBody(r);
    [6, 7, 8].forEach(c => { r.getCell(c).numFmt = '[h]:mm'; });
    r.getCell(9).numFmt = '0.0%'; r.getCell(9).fill = solid(pctFill(d.pct));
    if (d.T.flagged) r.getCell(10).fill = solid(RED);
    if (d.deviations.length) r.getCell(11).fill = solid(RED);
    r.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' }; r.getCell(1).font = { bold: true, size: 9 };
  });
  [26, 20, 10, 10, 12, 14, 14, 12, 14, 12, 14].forEach((w, i) => { sw.getColumn(i + 1).width = w; });
  sw.addRow([]);
  const footnote = (text, color) => {
    const r = sw.addRow([text]); sw.mergeCells(r.number, 1, r.number, 11); r.height = Math.max(15, Math.ceil(text.length / 150) * 13);
    Object.assign(r.getCell(1), { font: { italic: true, size: 9, ...(color ? { color: { argb: color } } : {}) }, alignment: { wrapText: true, vertical: 'top' } });
  };
  footnote(`Engaged time = fixed minutes of each appointment's treatment category: ${rep.categories.map(c => `${c.name} ${c.minutes} min`).join(', ') || 'none defined'}; treatments matching no category are skipped. Engagement % = engaged time / (shift time - unavailable time) on present days.`);
  footnote(`Leave = ${rep.autoLeave ? 'marked leave, or a working day with no appointments' : 'marked leave'}. Sundays are weekly off. Red-flag day = a day with a missed or wrong check-in / check-out, or an appointment not counted because its treatment category is missing.`);
  if (rep.unmapped.length) footnote(`Skipped treatments (no category, not counted): ${rep.unmapped.map(([name, n]) => `${name} (${n})`).join(', ')}`, 'FFB71C1C');

  // One sheet per doctor
  rep.doctors.forEach(d => {
    const ws = wb.addWorksheet(uname(d.name), { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const COLS = 11;
    banner(ws, `${d.name} - ${sub}`, COLS, 13);
    const s = ws.addRow([`Shift ${fmtClock(d.shift.from)} - ${fmtClock(d.shift.to)}  |  Present ${d.T.present} day(s)  |  Leave ${d.T.leave} day(s)  |  Engaged ${fmtHM(d.T.engaged)}  |  Unavailable ${fmtHM(d.T.unavail)}  |  Idle ${fmtHM(d.T.idle)}  |  Engagement ${(d.pct * 100).toFixed(1)}%  |  Red-flag days ${d.T.flagged}`]);
    ws.mergeCells(s.number, 1, s.number, COLS); Object.assign(s.getCell(1), { font: { italic: true, size: 9 }, alignment: { horizontal: 'center' } });
    ws.addRow([]);
    const hr = ws.addRow(['Date', 'Day', 'Status', 'Shift', 'Appointments', 'Engaged (hh:mm)', 'Unavailable slots', 'Unavailable (hh:mm)', 'Idle (hh:mm)', 'Engagement %', 'Notes']);
    styleHead(hr); hr.height = 30;
    d.lines.forEach(l => {
      const r = ws.addRow([formatDateKey(l.dk), l.dow, l.status, l.shift]);
      styleBody(r);
      r.getCell(1).font = { bold: true, size: 9 };
      // A missed check-in / check-out turns the whole day red, with the reason in the Notes column.
      const redFlag = () => {
        if (!l.flag) return;
        r.getCell(11).value = `RED FLAG: ${l.flag}`;
        for (let c = 1; c <= COLS; c++) r.getCell(c).fill = solid(RED);
        [3, 11].forEach(c => { r.getCell(c).font = { bold: true, size: 9, color: { argb: 'FFB71C1C' } }; });
        r.height = Math.max(r.height || 15, Math.ceil((l.flag.length + 10) / 45) * 13);
      };
      if (l.status === 'Weekly off') { r.eachCell(c => { c.fill = solid('FFEEEEEE'); }); redFlag(); return; }
      if (l.status === 'Leave') {
        ws.mergeCells(r.number, 5, r.number, COLS);
        r.getCell(5).value = l.note ? `Leave - ${l.note}` : 'Leave';
        r.eachCell(c => { c.fill = solid('FFEDE7F6'); });
        r.getCell(3).font = { bold: true, size: 9, color: { argb: 'FF4527A0' } };
        return;
      }
      const slots = l.unavSlots.map(slotText);
      r.getCell(5).value = l.appts;
      r.getCell(6).value = frac(l.engaged); r.getCell(6).numFmt = '[h]:mm';
      r.getCell(7).value = slots.join('\n');
      if (slots.length) { r.getCell(7).fill = solid('FFFFE0B2'); r.height = Math.max(15, slots.reduce((n, t) => n + Math.ceil(t.length / 40), 0) * 13); }
      r.getCell(8).value = frac(l.unavMin); r.getCell(8).numFmt = '[h]:mm';
      r.getCell(9).value = frac(l.idle); r.getCell(9).numFmt = '[h]:mm';
      r.getCell(10).value = l.pct; r.getCell(10).numFmt = '0.0%'; r.getCell(10).fill = solid(pctFill(l.pct));
      r.getCell(3).fill = solid('FFC8E6C9');
      redFlag();
    });
    const t = ws.addRow(['Total', '', `${d.T.present} present / ${d.T.leave} leave`, '', d.T.appts, frac(d.T.engaged), '', frac(d.T.unavail), frac(d.T.idle), d.pct, `${d.T.flagged} red-flag day(s)`]);
    styleBody(t); t.eachCell(c => { c.font = { bold: true, size: 9 }; c.fill = solid('FFE8EAF6'); });
    [6, 8, 9].forEach(c => { t.getCell(c).numFmt = '[h]:mm'; }); t.getCell(10).numFmt = '0.0%';

    // Check-in / check-out deviations below the daily report
    ws.addRow([]);
    const dt = ws.addRow([`Check-in / check-out deviations (${d.deviations.length})`]);
    ws.mergeCells(dt.number, 1, dt.number, COLS); dt.height = 20;
    Object.assign(dt.getCell(1), { font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } }, fill: solid('FFB71C1C'), alignment: { horizontal: 'center', vertical: 'middle' } });
    if (!d.deviations.length) {
      const n = ws.addRow(['No deviations.']); ws.mergeCells(n.number, 1, n.number, COLS); styleBody(n);
    } else {
      const dh = ws.addRow(['Date', 'Day', 'Patient', 'Treatment', 'Check-in', 'Check-out', 'Deviation', 'Category', 'Engaged (min)']);
      styleHead(dh); dh.height = 30;
      d.deviations.forEach(x => {
        const time = (v) => (v === undefined ? 'Not recorded' : fmtClock(v));
        const r = ws.addRow([x.dk ? formatDateKey(x.dk) : 'Not recorded', x.dow, x.patient || '-', x.treatment || '-', time(x.start), time(x.end), x.issue.text, x.category || 'Not mapped', x.minutes]);
        styleBody(r);
        [5, 6].forEach(c => { if (r.getCell(c).value === 'Not recorded') r.getCell(c).fill = solid(RED); });
        r.getCell(7).fill = solid(RED);
      });
    }

    // Appointments left out of the count because their treatment matches no category
    if (d.skipped.length) {
      ws.addRow([]);
      const st = ws.addRow([`Not counted - treatment category missing (${d.skipped.length})`]);
      ws.mergeCells(st.number, 1, st.number, COLS); st.height = 20;
      Object.assign(st.getCell(1), { font: { bold: true, size: 11, color: { argb: 'FFFFFFFF' } }, fill: solid('FFE65100'), alignment: { horizontal: 'center', vertical: 'middle' } });
      const sh2 = ws.addRow(['Date', 'Day', 'Patient', 'Treatment', 'Check-in', 'Check-out', 'Reason']);
      styleHead(sh2); sh2.height = 30;
      d.skipped.forEach(x => {
        const time = (v) => (v === undefined ? 'Not recorded' : fmtClock(v));
        const r = ws.addRow([x.dk ? formatDateKey(x.dk) : 'Not recorded', x.dow, x.patient || '-', x.treatment || '(blank)', time(x.start), time(x.end), 'Treatment category missing - not counted']);
        styleBody(r);
        r.getCell(7).fill = solid('FFFFE0B2');
      });
    }
    [12, 7, 18, 20, 13, 14, 36, 14, 13, 13, 44].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
  });

  return { buffer: await wb.xlsx.writeBuffer(), report: { doctors: rep.doctors.map(d => d.name), dates: rep.dates.length, months: [] , label: rep.label } };
}

export { formatMonthKey };
