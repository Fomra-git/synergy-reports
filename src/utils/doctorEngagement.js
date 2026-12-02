// Doctor Engagement report ("doctor_engagement" template type).
//
// For every doctor in the uploaded (branch) file, one table per doctor – placed side by side on a single sheet –
// showing how much of the doctor's fixed working day (default 8 hrs) was spent with appointments in the clinic.
//   Engaged time per day = union of all (check-in → check-out) intervals of that doctor's appointments that day
//                          (overlapping appointments are not double counted, capped at the daily working hours).
//   Sundays are holidays: they are not listed and not part of the available time.
// Self-contained: only re-uses the generic date/time/filter helpers of the Doctor Schedule util (read-only import).
import ExcelJS from 'exceljs';
import { parseDateKey, parseTimesInMinutes, applyGlobalFilters, formatMonthKey } from './consultationSchedule.js';

const clean = (s) => String(s ?? '').trim().replace(/^["'\s]+|["'\s]+$/g, '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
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

export const DEFAULT_DAILY_HOURS = 8;

// Minutes → "H:MM" text for notes.
const fmtHM = (mins) => `${Math.floor(mins / 60)}:${pad(Math.round(mins % 60))}`;

// Dropdown options from the uploaded file: available months (newest first) and the doctors found.
export function getEngagementOptions(allRows, template) {
  const rows = applyGlobalFilters(allRows, template);
  const doctors = new Set();
  const months = new Set();
  const dateSource = template.dateCol || template.checkInCol;
  rows.forEach(r => {
    const d = String(getVal(r, template.doctorCol) ?? '').trim();
    if (d) doctors.add(d.toLowerCase());
    const dk = parseDateKey(getVal(r, dateSource));
    if (dk) months.add(dk.slice(0, 7));
  });
  return { doctorCount: doctors.size, months: [...months].sort().reverse() };
}

// Merge overlapping [start, end] intervals and return the total covered minutes.
function unionMinutes(intervals) {
  if (!intervals.length) return 0;
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [cs, ce] = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    if (s <= ce) { if (e > ce) ce = e; } else { total += ce - cs; cs = s; ce = e; }
  }
  return total + (ce - cs);
}

// range (optional): { from, to } as 'YYYY-MM-DD' - only days inside it are reported (used for the all-months report).
export function buildDoctorEngagement(allRows, template, monthKey, range) {
  const rows = applyGlobalFilters(allRows, template);
  const dailyMin = Math.max(30, Math.round((parseFloat(template.dailyHours) || DEFAULT_DAILY_HOURS) * 60));
  const defaultDur = Math.max(0, parseInt(template.defaultDurationMin, 10) || 0); // only for appointments without a check-out time
  const dateSource = template.dateCol || template.checkInCol;

  // Pass 1: pick the month (latest in file unless chosen)
  let usedMonth = monthKey || '';
  if (!usedMonth) {
    rows.forEach(r => {
      const dk = parseDateKey(getVal(r, dateSource));
      if (dk && dk.slice(0, 7) > usedMonth) usedMonth = dk.slice(0, 7);
    });
  }
  const [yy, mm] = (usedMonth || '1970-01').split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(yy, mm, 0)).getUTCDate();

  // Working days = every day of the month except Sundays
  const workDays = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(Date.UTC(yy, mm - 1, d)).getUTCDay();
    const dayKey = `${yy}-${pad(mm)}-${pad(d)}`;
    if (range && ((range.from && dayKey < range.from) || (range.to && dayKey > range.to))) continue;
    if (dow !== 0) workDays.push({ day: d, dow: DOW[dow], date: `${pad(d)}/${pad(mm)}/${yy}` });
  }

  const doctors = new Map(); // key → { name, byDay: Map(day → { intervals[], appts }) , sundayAppts, noTime, noEnd, invalid }
  let skippedNoDoctor = 0;
  const branches = new Set();
  rows.forEach(r => {
    const dk = parseDateKey(getVal(r, dateSource));
    if (!usedMonth || !dk || dk.slice(0, 7) !== usedMonth) return;
    const name = String(getVal(r, template.doctorCol) ?? '').trim();
    if (!name) { skippedNoDoctor++; return; }
    const branch = template.branchCol ? String(getVal(r, template.branchCol) ?? '').trim() : '';
    if (branch) branches.add(branch);
    const key = `${name.toLowerCase()}|${branch.toLowerCase()}`;
    if (!doctors.has(key)) doctors.set(key, { key, name, byDay: new Map(), sundayAppts: 0, noTime: 0, noEnd: 0, invalid: 0 });
    const doc = doctors.get(key);

    const day = parseInt(dk.slice(8, 10), 10);
    if (new Date(Date.UTC(yy, mm - 1, day)).getUTCDay() === 0) { doc.sundayAppts++; return; }

    const inTimes = parseTimesInMinutes(getVal(r, template.checkInCol));
    if (!inTimes.length) { doc.noTime++; return; }
    const start = inTimes[0];
    // Engaged time = check-out minus check-in. Check-out: dedicated column, else the second time inside the check-in cell.
    let end;
    if (template.checkOutCol) {
      const outTimes = parseTimesInMinutes(getVal(r, template.checkOutCol));
      end = outTimes.length ? outTimes[outTimes.length - 1] : undefined;
    } else if (inTimes.length > 1) {
      end = inTimes[1];
    }

    if (!doc.byDay.has(day)) doc.byDay.set(day, { intervals: [], appts: 0 });
    const slot = doc.byDay.get(day);
    slot.appts++;
    if (end === undefined) {
      if (defaultDur > 0) slot.intervals.push([start, start + defaultDur]); else doc.noEnd++;
    } else if (end <= start) {
      doc.invalid++;
    } else {
      slot.intervals.push([start, end]);
    }
  });

  const list = [...doctors.values()]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map(doc => {
      let engagedTotal = 0, apptTotal = 0, activeDays = 0, cappedDays = 0;
      const days = workDays.map(wd => {
        const slot = doc.byDay.get(wd.day);
        const raw = slot ? unionMinutes(slot.intervals) : 0;
        const engaged = Math.min(raw, dailyMin);
        if (raw > dailyMin) cappedDays++;
        const appts = slot ? slot.appts : 0;
        engagedTotal += engaged; apptTotal += appts;
        if (appts > 0) activeDays++;
        return { ...wd, appts, engaged, idle: dailyMin - engaged, pct: engaged / dailyMin };
      });
      const available = dailyMin * workDays.length;
      return { key: doc.key, name: doc.name, days, apptTotal, activeDays, cappedDays, engagedTotal, available, idleTotal: available - engagedTotal, pct: available ? engagedTotal / available : 0, sundayAppts: doc.sundayAppts, noTime: doc.noTime, noEnd: doc.noEnd, invalid: doc.invalid };
    });

  return { usedMonth, label: formatMonthKey(usedMonth), doctors: list, workDays, dailyMin, skippedNoDoctor, branches: [...branches].sort() };
}

// Daily detail sheet of one month (one table per doctor, side by side)
function renderDailySheet(wb, rep, template) {
  const { doctors, dailyMin, workDays } = rep;
  const COLS = 5; // Date | Day | Engaged | Idle | Engagement %
  const GAP = 1;
  const stride = COLS + GAP;
  const totalCols = Math.max(COLS, doctors.length * stride - GAP);

  const ws = wb.addWorksheet(rep.isRange ? 'Doctor Engagement' : rep.label.slice(0, 31), { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const thin = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
  const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  const DAY_FMT = '[h]:mm';
  const dayFrac = (mins) => mins / 1440; // Excel time value
  const pctFill = (p) => (p >= 0.75 ? 'FFC8E6C9' : p >= 0.5 ? 'FFFFF9C4' : 'FFFFCDD2');

  // Show only the part of the branch name after the "Synergy Healthcare & Wellness" prefix
  const shortBranch = (b) => String(b)
    .replace(/&amp;/gi, '&')
    .replace(/^\s*synergy\b[^\n]*?\bwell\s?ness\b[\s\-–—,:|()[\]]*/i, '') // drop everything up to and including "...Wellness"
    .replace(/^[\s\-–—,:|()[\]]+|[\s\-–—,:|()[\]]+$/g, '')
    .trim();
  const branchText = [...new Set(rep.branches.map(shortBranch).filter(Boolean))].join(', ');
  const title = `${template.reportTitle || 'Doctor Engagement Report'}${branchText ? ' (' + branchText + ')' : ''} - ${rep.label}`;
  ws.addRow([title]);
  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 28;
  Object.assign(ws.getCell(1, 1), { font: { bold: true, size: 14, color: { argb: 'FFFFFFFF' } }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: solid('FF1A237E') });
  const sub = ws.addRow([`Working time per doctor: ${fmtHM(dailyMin)} hrs/day  |  Sundays are holidays and excluded  |  Working days: ${workDays.length}  |  Available hours per doctor: ${fmtHM(dailyMin * workDays.length)}`]);
  ws.mergeCells(2, 1, 2, totalCols);
  Object.assign(sub.getCell(1), { font: { italic: true, size: 9 }, alignment: { horizontal: 'center' } });
  ws.addRow([]);

  const top = ws.rowCount + 1; // first row of the tables
  const setCell = (r, c, value, o = {}) => {
    const cell = ws.getCell(r, c);
    if (value !== null) cell.value = value; // never blank out a merged master through its styled slave cells
    Object.assign(cell, { border: thin, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, font: { size: 9 }, ...o });
    return cell;
  };

  doctors.forEach((doc, i) => {
    const c0 = 1 + i * stride;
    let r = top;

    ws.mergeCells(r, c0, r, c0 + COLS - 1);
    setCell(r, c0, doc.name, { font: { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }, fill: solid('FF1A237E') });
    for (let c = 1; c < COLS; c++) setCell(r, c0 + c, null, { font: { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }, fill: solid('FF1A237E') });
    ws.getRow(r).height = Math.max(ws.getRow(r).height || 0, 24);
    r++;

    ['Date', 'Day', 'Engaged (hh:mm)', 'Idle (hh:mm)', 'Engagement %'].forEach((h, k) => {
      setCell(r, c0 + k, h, { font: { bold: true, size: 9, color: { argb: 'FFFFFFFF' } }, fill: solid('FF2E7D32') });
    });
    ws.getRow(r).height = Math.max(ws.getRow(r).height || 0, 30);
    r++;

    doc.days.forEach(d => {
      setCell(r, c0, d.date, { font: { size: 9, bold: true } });
      setCell(r, c0 + 1, d.dow);
      setCell(r, c0 + 2, dayFrac(d.engaged), { numFmt: DAY_FMT });
      setCell(r, c0 + 3, dayFrac(d.idle), { numFmt: DAY_FMT });
      setCell(r, c0 + 4, d.pct, { numFmt: '0.0%', fill: solid(d.appts ? pctFill(d.pct) : 'FFF5F5F5') });
      r++;
    });

    // Monthly totals
    const tot = { font: { bold: true, size: 10 }, fill: solid('FFE8EAF6') };
    ws.mergeCells(r, c0, r, c0 + 1);
    setCell(r, c0, rep.isRange ? 'Total' : 'Month Total', tot); setCell(r, c0 + 1, null, tot);
    setCell(r, c0 + 2, dayFrac(doc.engagedTotal), { ...tot, numFmt: DAY_FMT });
    setCell(r, c0 + 3, dayFrac(doc.idleTotal), { ...tot, numFmt: DAY_FMT });
    setCell(r, c0 + 4, doc.pct, { ...tot, numFmt: '0.0%', fill: solid(pctFill(doc.pct)) });
    r += 2;

    // Monthly summary block
    ws.mergeCells(r, c0, r, c0 + COLS - 1);
    setCell(r, c0, rep.isRange ? 'Summary' : 'Monthly Summary', { font: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } }, fill: solid('FF1A237E') });
    for (let c = 1; c < COLS; c++) setCell(r, c0 + c, null, { font: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } }, fill: solid('FF1A237E') });
    r++;
    const sum = [
      ['Working days (excl. Sundays)', workDays.length, null],
      ['Days with appointments', doc.activeDays, null],
      ['Total appointments', doc.apptTotal, null],
      ['Available hours', dayFrac(doc.available), DAY_FMT],
      ['Engaged hours', dayFrac(doc.engagedTotal), DAY_FMT],
      ['Idle hours', dayFrac(doc.idleTotal), DAY_FMT],
      ['Avg engaged per working day', dayFrac(workDays.length ? doc.engagedTotal / workDays.length : 0), DAY_FMT],
      ['Engagement %', doc.pct, '0.0%'],
    ];
    sum.forEach(([label, val, fmt]) => {
      ws.mergeCells(r, c0, r, c0 + 2);
      setCell(r, c0, label, { font: { size: 9, bold: true }, alignment: { horizontal: 'left', vertical: 'middle' } });
      for (let c = 1; c < 3; c++) setCell(r, c0 + c, null);
      ws.mergeCells(r, c0 + 3, r, c0 + 4);
      setCell(r, c0 + 3, val, { font: { size: 9, bold: true }, ...(fmt ? { numFmt: fmt } : {}) });
      setCell(r, c0 + 4, null);
      r++;
    });
  });

  // Notes
  let nr = ws.rowCount + 2;
  const note = (txt) => { ws.getCell(nr, 1).value = txt; ws.getCell(nr, 1).font = { italic: true, size: 9, color: { argb: 'FFB71C1C' } }; nr++; };
  ws.getCell(nr, 1).value = 'Engaged = check-out time minus check-in time of each appointment (overlaps counted once, max ' + fmtHM(dailyMin) + ' per day). Idle = working time minus engaged. Colour: green ≥ 75%, yellow 50-75%, red < 50%.';
  ws.getCell(nr, 1).font = { size: 9, bold: true }; nr++;
  doctors.forEach(d => {
    if (d.sundayAppts) note(`${d.name}: ${d.sundayAppts} appointment(s) on Sundays were ignored.`);
    if (d.noTime) note(`${d.name}: ${d.noTime} row(s) have no readable check-in time and are not counted.`);
    if (d.noEnd) note(`${d.name}: ${d.noEnd} appointment(s) have no check-out time - not counted in engaged time.`);
    if (d.invalid) note(`${d.name}: ${d.invalid} appointment(s) have a check-out earlier than check-in - not counted in engaged time.`);
    if (d.cappedDays) note(`${d.name}: engaged time was capped at ${fmtHM(dailyMin)} on ${d.cappedDays} day(s).`);
  });

  for (let i = 0; i < doctors.length; i++) {
    const c0 = 1 + i * stride;
    [11, 7, 14, 13, 13].forEach((w, k) => { ws.getColumn(c0 + k).width = w; });
    if (i < doctors.length - 1) ws.getColumn(c0 + COLS).width = 3;
  }
  ws.views = [{ state: 'frozen', ySplit: top + 1 }];
}

// One daily report sheet per month (one table per doctor, side by side).
// Combine the per-month reports into one report listing every date of every month (one table per doctor).
function combineReports(reports, months) {
  const keys = new Map();
  reports.forEach(rep => rep.doctors.forEach(d => { if (!keys.has(d.key)) keys.set(d.key, d.name); }));
  const doctors = [...keys.entries()].map(([key, name]) => {
    const t = { key, name, days: [], apptTotal: 0, activeDays: 0, cappedDays: 0, engagedTotal: 0, available: 0, idleTotal: 0, sundayAppts: 0, noTime: 0, noEnd: 0, invalid: 0 };
    reports.forEach(rep => {
      const d = rep.doctors.find(x => x.key === key);
      if (d) {
        t.days.push(...d.days);
        ['apptTotal', 'activeDays', 'cappedDays', 'engagedTotal', 'available', 'idleTotal', 'sundayAppts', 'noTime', 'noEnd', 'invalid'].forEach(f => { t[f] += d[f]; });
      } else { // doctor had no appointments this month: all days idle
        rep.workDays.forEach(wd => t.days.push({ ...wd, appts: 0, engaged: 0, idle: rep.dailyMin, pct: 0 }));
        t.available += rep.dailyMin * rep.workDays.length;
        t.idleTotal += rep.dailyMin * rep.workDays.length;
      }
    });
    t.pct = t.available ? t.engagedTotal / t.available : 0;
    return t;
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const first = months[0], last = months[months.length - 1];
  return {
    usedMonth: first, label: first === last ? formatMonthKey(first) : `${formatMonthKey(first)} to ${formatMonthKey(last)}`,
    doctors, workDays: reports.flatMap(r => r.workDays), dailyMin: reports[0].dailyMin,
    branches: [...new Set(reports.flatMap(r => r.branches))].sort(),
  };
}

// Date range (first to last date) present in the uploaded file, as 'YYYY-MM-DD'.
function getDataRange(allRows, template) {
  const rows = applyGlobalFilters(allRows, template);
  const dateSource = template.dateCol || template.checkInCol;
  let from = '', to = '';
  rows.forEach(r => {
    if (!String(getVal(r, template.doctorCol) ?? '').trim()) return;
    const dk = parseDateKey(getVal(r, dateSource));
    if (!dk) return;
    if (!from || dk < from) from = dk;
    if (!to || dk > to) to = dk;
  });
  return { from, to };
}
const fmtDateKey = (k) => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;

// monthKey: one calendar month (one sheet).
// empty (all months): ONE sheet covering only the dates available in the uploaded file (first date to last date).
export async function buildDoctorEngagementWorkbook(rows, template, monthKey) {
  const months = monthKey ? [monthKey] : getEngagementOptions(rows, template).months.slice().sort();
  const range = monthKey ? null : getDataRange(rows, template);
  const reports = months.map(m => buildDoctorEngagement(rows, template, m, range));
  const wb = new ExcelJS.Workbook();
  let withData = reports.filter(rep => rep.doctors.length);
  if (!monthKey && withData.length) {
    const combinedRep = withData.length > 1 ? combineReports(withData, withData.map(r => r.usedMonth)) : withData[0];
    combinedRep.isRange = true;
    combinedRep.label = `${fmtDateKey(range.from)} to ${fmtDateKey(range.to)}`;
    withData = [combinedRep];
  }
  withData.forEach(rep => renderDailySheet(wb, rep, template));
  if (!withData.length) wb.addWorksheet('Doctor Engagement').addRow(['No appointments found']);

  const names = new Map();
  withData.forEach(rep => rep.doctors.forEach(d => { if (!names.has(d.name.toLowerCase())) names.set(d.name.toLowerCase(), d.name); }));
  const doctors = [...names.values()];
  const used = months.length === 1 ? months[0] : (months.length ? `${months[0]}_to_${months[months.length - 1]}` : '');
  return { buffer: await wb.xlsx.writeBuffer(), report: { doctors, usedMonth: used, months } };
}
