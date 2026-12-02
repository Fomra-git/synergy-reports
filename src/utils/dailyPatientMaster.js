// Daily Patient Master report ("daily_patient_master" template type).
//
// One sheet per day. One row per patient, one column per hourly time slot (6 AM-7 AM … up to the closing hour).
// Each appointment is plotted in the slot(s) it occupies as  <Doctor code>-<Treatment letter>,  e.g. "An-F".
//   Doctor code  = first two letters of the doctor's name (title "Dr." ignored); when two different doctors would get
//                  the same code, the third letter is added (and further letters if still equal).
//   Treatment    = first letter of the treatment name.
// The actual time (check-out minus check-in) is compared with the standard time the admin defined for the treatment
// (keyword -> minutes, e.g. "review" 15, "fitness" 60). The cell is shaded green (as defined), orange (exceeded) or
// blue (reduced); grey when the treatment has no defined time and light when there is no usable check-out time.
import ExcelJS from 'exceljs';
import { parseDateKey, parseTimesInMinutes, applyGlobalFilters, formatDateKey } from './consultationSchedule.js';

const clean = (s) => String(s ?? '').trim().replace(/^["'\s]+|["'\s]+$/g, '').trim();
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const lc = (s) => String(s ?? '').replace(/[[\]]/g, '').toLowerCase().trim();

const getVal = (row, col) => {
  if (!col || !row) return '';
  const c = clean(col);
  if (row[c] !== undefined && row[c] !== null) return row[c];
  const n = norm(c);
  const k = Object.keys(row).find(key => norm(key) === n);
  return k !== undefined ? row[k] : '';
};

export const DEFAULT_TREATMENT_TIMINGS = [
  { id: 'tt_review', keyword: 'review', minutes: 15 },
  { id: 'tt_fitness', keyword: 'fitness', minutes: 60 },
];

export const STATUS_META = {
  ok:     { label: 'As defined time',            argb: 'FFC8E6C9' },
  long:   { label: 'Exceeded defined time',      argb: 'FFFFB74D' },
  short:  { label: 'Less than defined time',     argb: 'FF90CAF9' },
  nostd:  { label: 'No time defined for treatment', argb: 'FFE0E0E0' },
  noend:  { label: 'No valid check-out time',    argb: 'FFFFF9C4' },
};
const STATUS_RANK = { long: 5, short: 4, noend: 3, nostd: 2, ok: 1 };

const slotLabel = (h) => {
  const f = (x) => `${(x % 12) || 12} ${x % 24 >= 12 ? 'PM' : 'AM'}`;
  return `${f(h)} - ${f(h + 1)}`;
};

// "Dr. Anil Kumar" -> "anilkumar" (letters only, title removed)
const doctorLetters = (name) =>
  String(name || '').replace(/^\s*(dr|doctor)\b[.\s]*/i, '').replace(/[^A-Za-z]/g, '');

// Unique short code per doctor: 2 letters, 3 where two doctors collide, more only if still equal.
export function buildDoctorCodes(names) {
  const unique = [...new Set(names.filter(Boolean))];
  const letters = new Map(unique.map(n => [n, doctorLetters(n) || String(n).replace(/[^A-Za-z0-9]/g, '') || '??']));
  const len = new Map(unique.map(n => [n, 2]));
  const codeOf = (n) => {
    const l = letters.get(n); const k = len.get(n);
    const c = l.slice(0, k);
    return c.charAt(0).toUpperCase() + c.slice(1).toLowerCase();
  };
  for (let guard = 0; guard < 20; guard++) {
    const groups = new Map();
    unique.forEach(n => { const c = codeOf(n).toLowerCase(); (groups.get(c) || groups.set(c, []).get(c)).push(n); });
    let changed = false;
    groups.forEach(g => {
      if (g.length < 2) return;
      g.forEach(n => { if (len.get(n) < letters.get(n).length) { len.set(n, len.get(n) + 1); changed = true; } });
    });
    if (!changed) break;
  }
  const out = {};
  unique.forEach(n => { out[n] = codeOf(n); });
  return out;
}

const treatmentLetter = (t) => {
  const m = String(t || '').match(/[A-Za-z0-9]/);
  return m ? m[0].toUpperCase() : '?';
};

const standardFor = (treatment, timings) => {
  const t = lc(treatment);
  if (!t) return null;
  // longest keyword wins, so "fitness review" can be defined separately from "review"
  const hits = (timings || []).filter(x => x.keyword && t.includes(lc(x.keyword))).sort((a, b) => lc(b.keyword).length - lc(a.keyword).length);
  return hits.length ? hits[0] : null;
};

// Dropdown options from the uploaded file
export function getDailyPatientOptions(allRows, template) {
  const rows = applyGlobalFilters(allRows, template);
  const src = template.dateCol || template.checkInCol;
  const dates = new Set();
  const patients = new Set();
  rows.forEach(r => {
    const dk = parseDateKey(getVal(r, src));
    if (!dk) return;
    dates.add(dk);
    const p = String(getVal(r, template.patientCol) ?? '').trim();
    if (p) patients.add(p.toLowerCase());
  });
  return { dates: [...dates].sort().reverse(), patientCount: patients.size };
}

// dateKey: 'YYYY-MM-DD' for a single day, empty for every day found.
export function buildDailyPatientMaster(allRows, template, dateKey) {
  const rows = applyGlobalFilters(allRows, template);
  const startH = Math.min(23, Math.max(0, parseInt(template.startHour, 10) || 6));
  const endH = Math.min(24, Math.max(startH + 1, parseInt(template.endHour, 10) || 20));
  const slotCount = endH - startH;
  const tol = Math.max(0, parseFloat(template.toleranceMin) || 0);
  const timings = (template.treatmentTimings || []).filter(t => t.keyword && parseFloat(t.minutes) > 0)
    .map(t => ({ ...t, minutes: parseFloat(t.minutes) }));
  const src = template.dateCol || template.checkInCol;

  const appts = [];
  let noPatient = 0, noTime = 0, outside = 0;
  const branches = new Set();
  rows.forEach(r => {
    const dk = parseDateKey(getVal(r, src));
    if (!dk || (dateKey && dk !== dateKey)) return;
    const patient = String(getVal(r, template.patientCol) ?? '').trim();
    if (!patient) { noPatient++; return; }
    const ins = parseTimesInMinutes(getVal(r, template.checkInCol));
    if (!ins.length) { noTime++; return; }
    const start = ins[0];
    let end;
    if (template.checkOutCol) {
      const o = parseTimesInMinutes(getVal(r, template.checkOutCol));
      end = o.length ? o[o.length - 1] : undefined;
    } else if (ins.length > 1) end = ins[1];
    if (end !== undefined && end <= start) end = undefined;
    const doctor = String(getVal(r, template.doctorCol) ?? '').trim();
    const treatment = String(getVal(r, template.treatmentCol) ?? '').replace(/[[\]]/g, '').trim();
    const branch = template.branchCol ? String(getVal(r, template.branchCol) ?? '').trim() : '';
    if (branch) branches.add(branch);
    appts.push({ dk, patient, doctor, treatment, start, end });
  });

  const codes = buildDoctorCodes(appts.map(a => a.doctor)); // stable across all days of the report
  const treatLegend = new Map(); // letter -> Set(treatment names)
  const dayMap = new Map(); // dk -> Map(patientKey -> {name, first, cells[slot] -> [appt]})
  appts.forEach(a => {
    const std = standardFor(a.treatment, timings);
    let status, actual = null, diff = null;
    if (a.end === undefined) status = 'noend';
    else {
      actual = a.end - a.start;
      if (!std) status = 'nostd';
      else {
        diff = actual - std.minutes;
        status = diff > tol ? 'long' : diff < -tol ? 'short' : 'ok';
      }
    }
    const letter = treatmentLetter(a.treatment);
    if (!treatLegend.has(letter)) treatLegend.set(letter, new Set());
    if (a.treatment) treatLegend.get(letter).add(a.treatment);
    const code = a.doctor ? codes[a.doctor] : '??';
    const text = `${code}-${letter}`;

    const rawFirst = Math.floor((a.start - startH * 60) / 60);
    const lastMin = a.end !== undefined ? a.end - 1 : a.start;
    const rawLast = Math.floor((lastMin - startH * 60) / 60);
    if (rawFirst < 0 || rawLast >= slotCount) outside++;
    const first = Math.min(slotCount - 1, Math.max(0, rawFirst));
    const last = Math.min(slotCount - 1, Math.max(first, rawLast));

    if (!dayMap.has(a.dk)) dayMap.set(a.dk, new Map());
    const pm = dayMap.get(a.dk);
    const pk = a.patient.toLowerCase();
    if (!pm.has(pk)) pm.set(pk, { name: a.patient, firstStart: a.start, cells: Array.from({ length: slotCount }, () => []), total: 0, count: 0 });
    const p = pm.get(pk);
    p.firstStart = Math.min(p.firstStart, a.start);
    p.count++;
    if (actual !== null) p.total += actual;
    for (let s = first; s <= last; s++) {
      p.cells[s].push({ text: s === first ? text : '↔', status, std, actual, diff, appt: a, cont: s !== first });
    }
  });

  const days = [...dayMap.keys()].sort().map(dk => ({
    dk,
    patients: [...dayMap.get(dk).values()].sort((a, b) => a.firstStart - b.firstStart || a.name.localeCompare(b.name)),
  }));

  return {
    days, startH, endH, slotCount, tol, timings, codes, treatLegend, branches: [...branches].sort(),
    stats: { appointments: appts.length, noPatient, noTime, outside },
  };
}

const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

export async function buildDailyPatientMasterWorkbook(rows, template, dateKey) {
  const rep = buildDailyPatientMaster(rows, template, dateKey);
  const wb = new ExcelJS.Workbook();
  const used = new Set();
  const sheetName = (dk) => {
    let n = formatDateKey(dk).replace(/\//g, '-'); let i = 2;
    while (used.has(n)) n = `${formatDateKey(dk).replace(/\//g, '-')} (${i++})`;
    used.add(n); return n;
  };
  const shortBranch = (b) => String(b).replace(/&amp;/gi, '&')
    .replace(/^\s*synergy\b[^\n]*?\bwell\s?ness\b[\s\-–—,:|()[\]]*/i, '').trim();
  const branchText = [...new Set(rep.branches.map(shortBranch).filter(Boolean))].join(', ');
  const timingText = rep.timings.length ? rep.timings.map(t => `${t.keyword} ${t.minutes} min`).join(', ') : 'none defined';

  rep.days.forEach(day => {
    const ws = wb.addWorksheet(sheetName(day.dk), { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const FIXED = 2; // S.No, Patient
    const totalCols = FIXED + rep.slotCount + 2;
    const title = `${template.reportTitle || 'Daily Patient Master'}${branchText ? ' (' + branchText + ')' : ''} - ${formatDateKey(day.dk)}`;
    ws.addRow([title]);
    ws.mergeCells(1, 1, 1, totalCols);
    ws.getRow(1).height = 28;
    Object.assign(ws.getCell(1, 1), { font: { bold: true, size: 14, color: { argb: 'FFFFFFFF' } }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: solid('FF1A237E') });
    const sub = ws.addRow([`Cell = Doctor code - Treatment letter  |  Defined times: ${timingText}${rep.tol ? ` (±${rep.tol} min allowed)` : ''}  |  Patients: ${day.patients.length}`]);
    ws.mergeCells(2, 1, 2, totalCols);
    Object.assign(sub.getCell(1), { font: { italic: true, size: 9 }, alignment: { horizontal: 'center' } });
    ws.addRow([]);

    const headers = ['S.No', 'Patient', ...Array.from({ length: rep.slotCount }, (_, i) => slotLabel(rep.startH + i)), 'Appts', 'Actual time (min)'];
    const hr = ws.addRow(headers);
    hr.height = 32;
    hr.eachCell(c => Object.assign(c, { font: { bold: true, size: 9, color: { argb: 'FFFFFFFF' } }, fill: solid('FF2E7D32'), border: thin, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true } }));

    day.patients.forEach((p, i) => {
      const r = ws.addRow([i + 1, p.name, ...p.cells.map(() => ''), p.count, p.total || '']);
      r.eachCell({ includeEmpty: true }, c => Object.assign(c, { border: thin, font: { size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true } }));
      r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
      r.getCell(2).font = { size: 9, bold: true };
      p.cells.forEach((list, s) => {
        if (!list.length) return;
        const cell = r.getCell(FIXED + 1 + s);
        cell.value = list.map(x => x.text).join('\n');
        const worst = list.reduce((w, x) => (STATUS_RANK[x.status] > STATUS_RANK[w.status] ? x : w), list[0]);
        cell.fill = solid(STATUS_META[worst.status].argb);
        cell.font = { size: 9, bold: true };
        const notes = list.filter(x => !x.cont).map(x => {
          const a = x.appt;
          const std = x.std ? `defined ${x.std.minutes} min` : 'no defined time';
          const act = x.actual !== null ? `actual ${x.actual} min` : 'no check-out';
          const d = x.diff ? ` (${x.diff > 0 ? '+' : ''}${x.diff} min)` : '';
          return `${a.doctor || '-'} | ${a.treatment || '-'} | ${act}, ${std}${d}`;
        });
        if (notes.length) cell.note = notes.join('\n');
      });
    });

    // Legend
    let r = ws.rowCount + 2;
    const put = (c, v, o = {}) => { const cell = ws.getCell(r, c); cell.value = v; Object.assign(cell, { font: { size: 9 }, ...o }); return cell; };
    put(1, 'Colour key', { font: { bold: true, size: 10 } }); r++;
    Object.values(STATUS_META).forEach(m => {
      put(1, '', { fill: solid(m.argb), border: thin });
      ws.mergeCells(r, 2, r, 6); put(2, m.label); r++;
    });
    put(1, '↔ = appointment continues from the previous slot', { font: { italic: true, size: 9 } }); r += 2;
    put(1, 'Doctor codes', { font: { bold: true, size: 10 } }); r++;
    Object.entries(rep.codes).sort((a, b) => a[1].localeCompare(b[1])).forEach(([name, code]) => {
      put(1, code, { font: { bold: true, size: 9 }, border: thin, alignment: { horizontal: 'center' } });
      ws.mergeCells(r, 2, r, 6); put(2, name); r++;
    });
    r++;
    put(1, 'Treatment letters', { font: { bold: true, size: 10 } }); r++;
    [...rep.treatLegend.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([letter, set]) => {
      put(1, letter, { font: { bold: true, size: 9 }, border: thin, alignment: { horizontal: 'center' } });
      ws.mergeCells(r, 2, r, 8); put(2, [...set].sort().join(', ')); r++;
    });
    const s = rep.stats;
    if (s.noPatient || s.noTime || s.outside) {
      r++;
      if (s.noPatient) { put(1, `${s.noPatient} row(s) without patient name were ignored.`, { font: { italic: true, size: 9, color: { argb: 'FFB71C1C' } } }); r++; }
      if (s.noTime) { put(1, `${s.noTime} row(s) without a readable check-in time were ignored.`, { font: { italic: true, size: 9, color: { argb: 'FFB71C1C' } } }); r++; }
      if (s.outside) { put(1, `${s.outside} appointment(s) fall partly outside ${slotLabel(rep.startH).split(' - ')[0]} - ${slotLabel(rep.endH - 1).split(' - ')[1]} and were placed in the nearest slot.`, { font: { italic: true, size: 9, color: { argb: 'FFB71C1C' } } }); }
    }

    ws.getColumn(1).width = 7;
    ws.getColumn(2).width = 26;
    for (let i = 0; i < rep.slotCount; i++) ws.getColumn(FIXED + 1 + i).width = 11;
    ws.getColumn(FIXED + rep.slotCount + 1).width = 8;
    ws.getColumn(FIXED + rep.slotCount + 2).width = 14;
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 4 }];
  });

  if (!rep.days.length) wb.addWorksheet('Daily Patient Master').addRow(['No appointments found']);
  return {
    buffer: await wb.xlsx.writeBuffer(),
    report: { days: rep.days.map(d => d.dk), patients: rep.days.reduce((n, d) => n + d.patients.length, 0), appointments: rep.stats.appointments },
  };
}
