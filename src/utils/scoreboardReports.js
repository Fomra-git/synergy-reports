// Score Board and Fitness Scoreboard generators, shared by the Generate Report page (browser) and the daily
// automation job (Node, see /automation). Keep this file free of browser APIs and use ".js" import paths.
import ExcelJS from 'exceljs';
import XLSX from './xlsxSafe.js';
import { assertSafeExpression } from './safeFormula.js';

// Read an Excel/CSV file (ArrayBuffer / Buffer) into cleaned row objects (merged-cell fill-down + header cleanup).
export function readMasterRows(data) {
  const workbook = XLSX.read(data, { type: 'array' });
  const ws = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  if (ws['!merges'] && rows.length > 0) {
    const headers = Object.keys(rows[0]);
    ws['!merges'].forEach(range => {
      const { s, e } = range;
      for (let c = s.c; c <= e.c; c++) {
        const headerName = headers[c];
        if (!headerName) continue;
        const firstDataRowIdx = s.r - 1;
        if (firstDataRowIdx < 0) continue;
        const sourceRow = rows[firstDataRowIdx];
        if (!sourceRow) return;
        const val = sourceRow[headerName];
        if (val === undefined || val === null || val === '') return;
        for (let r = s.r; r <= e.r; r++) {
          const targetRowIdx = r - 1;
          if (targetRowIdx >= 0 && targetRowIdx < rows.length && rows[targetRowIdx][headerName] === '') {
            rows[targetRowIdx][headerName] = val;
          }
        }
      }
    });
  }
  const clean = (str) => String(str || '').trim().replace(/^["'\s]+|["'\s]+$/g, '').replace(/[​-‍﻿]/g, '').trim();
  rows.forEach(row => {
    Object.keys(row).forEach(key => {
      const c = clean(key);
      if (c !== key) { row[c] = row[key]; delete row[key]; }
    });
  });
  return rows;
}

export const parseSafeNum = (val) => {
   if (val === null || val === undefined || val === '') return 0;
   if (typeof val === 'number') return val;
   const cleaned = String(val).replace(/[^0-9.-]/g, '');
   const num = parseFloat(cleaned);
   return isNaN(num) ? 0 : num;
};

export const cleanFieldName = (str) =>
   String(str || '')
     .trim()
     .replace(/^["'\s]+|["'\s]+$/g, '')
     .replace(/[\u200B-\u200D\uFEFF]/g, '')
     .trim();

export const parseReportDate = (rawVal) => {
   if (rawVal === undefined || rawVal === null || rawVal === '') return null;
   if (typeof rawVal === 'number') {
      if (rawVal > 20000 && rawVal < 100000) return new Date(Math.round((rawVal - 25569) * 86400 * 1000));
      return null;
   }
   let s = String(rawVal).trim();
   // Numeric strings that are actually Excel date serials (e.g. "46094.00012")
   if (/^\d+(?:\.\d+)?$/.test(s)) {
      const _sn = parseFloat(s);
      if (_sn > 20000 && _sn < 100000) return new Date(Math.round((_sn - 25569) * 86400 * 1000));
   }
   const longMatch = s.match(/.*,\s+(.*?)\s+,\s+.*/);
   if (longMatch) s = longMatch[1];
   const d = new Date(s);
   if (!isNaN(d.getTime())) return d;
   let fallbackStr = s.replace(/\s+-\s+/, ' ');
   let fallbackStr2 = fallbackStr.replace(/\s+-\s+/, ' '); // handle possible double dashes
   const d2 = new Date(fallbackStr2);
   if (!isNaN(d2.getTime())) return d2;
   const s2 = s.toLowerCase();
   const monthsF = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
   
   if (s2.includes('week')) {
     const m = s.match(/Week\s+(\d+)/i);
     if (m) return new Date(2000, 0, parseInt(m[1])); 
   }

   const mOnlyIdx = monthsF.findIndex(mon => mon === s2.substring(0, 3));
   if (mOnlyIdx >= 0 && s2.length <= 9 && !/\d/.test(s2)) {
      const md = new Date(); md.setMonth(mOnlyIdx); md.setDate(1); return md;
   }

   const mdy = s.match(/([a-z]+)\s+(\d\d?)\s*[-,]?\s*(\d\d\d\d)/i);
   if (mdy) {
      const mIdx = monthsF.indexOf(mdy[1].toLowerCase().slice(0, 3));
      if (mIdx >= 0) return new Date(parseInt(mdy[3]), mIdx, parseInt(mdy[2]));
   }
   const dmy = s.match(/(\d\d?)\s+([a-z]+)\s+(\d\d\d\d)/i);
   if (dmy) {
      const mIdx = monthsF.indexOf(dmy[2].toLowerCase().slice(0, 3));
      if (mIdx >= 0) return new Date(parseInt(dmy[3]), mIdx, parseInt(dmy[1]));
   }
   return null;
};

export const getMasterValue = (row, source) => {
  if (!source || !row) return '';
  const src = cleanFieldName(source);
  if (row[src] !== undefined && row[src] !== null) return row[src];
  const normalize = (str) => String(str || "").toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanSource = normalize(src);
  const matchingKey = Object.keys(row).find(k => normalize(k) === cleanSource);
  return matchingKey ? row[matchingKey] : '';
};

export const parseTimeValue = (val) => {
  if (val === undefined || val === null || val === '') return null;
  // Excel stores time-only as a fractional day in [0, 1)
  if (typeof val === 'number') {
    if (val >= 0 && val < 1) return val * 24 * 60 * 60 * 1000;
    return val;
  }
  const s = String(val).trim();
  if (s === '') return null;
  const num = Number(s);
  if (!isNaN(num)) {
    if (num >= 0 && num < 1) return num * 24 * 60 * 60 * 1000;
    return num;
  }
  // HH:MM AM/PM or H:MM AM/PM
  const ampm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (ampm) {
    let h = parseInt(ampm[1], 10);
    const m = parseInt(ampm[2], 10);
    const sec = ampm[3] ? parseInt(ampm[3], 10) : 0;
    if (ampm[4].toUpperCase() === 'PM' && h !== 12) h += 12;
    if (ampm[4].toUpperCase() === 'AM' && h === 12) h = 0;
    return h * 3600000 + m * 60000 + sec * 1000;
  }
  // HH:MM or HH:MM:SS (24-hour)
  const parts = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (parts) {
    return parseInt(parts[1], 10) * 3600000 + parseInt(parts[2], 10) * 60000 + (parts[3] ? parseInt(parts[3], 10) * 1000 : 0);
  }
  const date = new Date(s);
  if (!isNaN(date.getTime())) return date.getTime();
  return null;
};

const evaluateSbFormula = (formula, ctx) => {
  if (!formula) return 0;
  try {
    let f = formula;
    f = f.replace(/\{{1,2}\s*SUM_ALL\s*\(([^)]+)\)\s*\}{1,2}/ig, 'SUM_ALL($1)');
    f = f.replace(/SUM_ALL\s*\(([^)]+)\)/ig, (match, inner) => {
       const innerKey = inner.trim().replace(/[{}]/g, '').toLowerCase();
       const targetKey = 'sum:' + innerKey;
       const matchingKey = Object.keys(ctx).find(k => k.toLowerCase() === targetKey);
       return matchingKey ? (ctx[matchingKey] || 0) : 0;
    });
    f = f.replace(/\{{1,2}([^}]+)\}{1,2}/g, (match, token) => {
       const key = token.trim().toLowerCase();
       let matchingKey = Object.keys(ctx).find(k => k.toLowerCase() === key);
       if (!matchingKey) matchingKey = Object.keys(ctx).find(k => k.toLowerCase() === 'sum:' + key);
       return matchingKey ? (ctx[matchingKey] || 0) : 0;
    });
    assertSafeExpression(f);
    const result = new Function('return (' + f + ')')();
    return isNaN(result) ? 0 : result;
  } catch (err) {
    console.error('Formula Eval Error:', formula, err);
    return 0;
  }
};

// options.combined: always use the branch-wise layout (it is also used whenever the data holds several branches).
// A row's "__branchFolder" names its branch when the branch column is missing or blank.
export const generateScoreboardReport = async (masterData, template, { combined = false } = {}) => {
  const MONTHS_SB = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const toLocalISO = (dateObj) => {
    if (!dateObj || isNaN(dateObj.getTime())) return null;
    const y = dateObj.getFullYear(), m = String(dateObj.getMonth() + 1).padStart(2, '0'), d = String(dateObj.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  };
  // Strips zero-width/invisible chars and normalizes non-breaking spaces, mirroring
  // cleanFieldName (used for headers) so real-world exports with hidden characters in
  // cell values (common in large production files) still match template filter values.
  const cleanVal = (v) => String(v == null ? '' : v).replace(/[​-‍﻿]/g, '').replace(/ /g, ' ').replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
  const parseSbDate = (val) => {
    if (!val && val !== 0) return null;
    if (typeof val === 'number') {
      if (val > 20000 && val < 100000) return toLocalISO(new Date(Math.round((val - 25569) * 86400 * 1000)));
      return null;
    }
    let s = cleanVal(val);
    // Numeric strings that are actually Excel date serials (e.g. a date column read as text)
    if (/^\d+(?:\.\d+)?$/.test(s)) {
      const sn = parseFloat(s);
      if (sn > 20000 && sn < 100000) return toLocalISO(new Date(Math.round((sn - 25569) * 86400 * 1000)));
    }
    const longMatch = s.match(/.*,\s+(.*?)\s+,\s+.*/);
    if (longMatch) s = longMatch[1];
    const dmy = s.match(/^(\d\d?)[./](\d\d?)[./](\d\d\d\d)$/);
    if (dmy) return toLocalISO(new Date(parseInt(dmy[3]), parseInt(dmy[2]) - 1, parseInt(dmy[1])));
    const d = new Date(s);
    if (!isNaN(d.getTime())) return toLocalISO(d);
    const foundM = MONTHS_SB.find(m => s.toLowerCase().includes(m));
    if (foundM) {
      const yr = s.match(/\d\d\d\d/), dy = s.match(/\d\d?/);
      if (yr && dy) return toLocalISO(new Date(parseInt(yr[0]), MONTHS_SB.indexOf(foundM), parseInt(dy[0])));
    }
    return null;
  };
  const sbEvalRule = (targetVal, operator, conditionVals = []) => {
    const tv = cleanVal(targetVal).toLowerCase();
    const evalSingle = (cv) => {
      const c = cleanVal(cv).toLowerCase();
      if (operator === '==') return tv === c;
      if (operator === '!=') return tv !== c;
      if (operator === 'contains') return tv.includes(c);
      if (operator === 'between') {
        const num = parseFloat(tv);
        return !isNaN(num) && num >= parseFloat(conditionVals[0] || '-Infinity') && num <= parseFloat(conditionVals[1] || 'Infinity');
      }
      return false;
    };
    if (operator === 'between') return evalSingle(null);
    if (conditionVals.length === 0) return true;
    if (operator === '!=') return conditionVals.every(c => evalSingle(c));
    return conditionVals.some(c => evalSingle(c));
  };
  const fmtCell = (cd) => {
    if (!cd) return '';
    const fCur = Math.round(cd.cur || 0), fTot = Math.round(cd.total || 0), fConv = Math.round(cd.conv || 0);
    if (cd.mode === 'triple') return '(' + fCur + ')(' + fTot + ')(' + fConv + ')';
    if (cd.mode === 'cumulative' || cd.mode === 'target') return fCur + '(' + fTot + ')';
    return String(fCur);
  };
  let sbMasterData = [...masterData];
  if (template.isGlobalFilterEnabled !== false && template.globalFilters && template.globalFilters.length > 0) {
    template.globalFilters.forEach(gf => {
      if (!gf.conditionCol) return;
      sbMasterData = sbMasterData.filter(row => sbEvalRule(getMasterValue(row, gf.conditionCol), gf.operator, gf.conditionVals || []));
    });
  }
  const dateCol = template.dateColumn;
  const allDatesSet = new Set();
  sbMasterData.forEach(r => { const d = parseSbDate(getMasterValue(r, dateCol)); if (d) allDatesSet.add(d); });
  const allDates = [...allDatesSet].sort();
  if (allDates.length === 0) throw new Error('Scoreboard: No dates found');
  const targetDate = allDates[allDates.length - 1];
  const pieces = targetDate.split('-').map(Number);
  const tY = pieces[0], tMo = pieces[1], tD = pieces[2];
  let periodStart, periodEnd;
  if (template.customStartDate && template.customEndDate) {
    periodStart = new Date(template.customStartDate);
    periodEnd = new Date(template.customEndDate);
  } else {
    const msd = parseInt(template.monthStartDay) || 26;
    periodStart = tD >= msd ? new Date(tY, tMo - 1, msd) : new Date(tY, tMo - 2, msd);
    periodEnd = new Date(periodStart.getFullYear(), periodStart.getMonth() + 1, msd - 1);
  }
  const tdObj = new Date(tY, tMo - 1, tD);
  const dayN = Math.max(1, Math.round((tdObj - periodStart) / 864e5) + 1);
  const daysInPeriod = Math.max(1, Math.round((periodEnd - periodStart) / 864e5) + 1);
  const nameCol = template.nameColumn;
  const rowBranch = (r) => cleanVal(getMasterValue(r, template.branchColumn)) || cleanVal(r.__branchFolder);
  const sectioned = combined || new Set(sbMasterData.map(rowBranch).filter(Boolean)).size > 1;
  const homeBranch = new Map(); // used for rows whose branch is blank
  sbMasterData.forEach(r => {
    const name = cleanVal(getMasterValue(r, nameCol)), branch = rowBranch(r);
    if (name && branch && !homeBranch.has(name)) homeBranch.set(name, branch);
  });
  // In the branch-wise layout the same doctor working at two branches gets a line in each.
  const doctors = new Map();
  sbMasterData.forEach(r => {
    const name = cleanVal(getMasterValue(r, nameCol));
    if (!name) return;
    const branch = sectioned ? rowBranch(r) || homeBranch.get(name) || '' : '';
    const key = JSON.stringify([branch, name]);
    if (!doctors.has(key)) doctors.set(key, { name, branch, rows: [] });
    doctors.get(key).rows.push(r);
  });
  const doctorList = [...doctors.values()];
  if (sectioned) {
    // Branches follow the order of the template's branch target list, then the order they appear in the data.
    const seen = [...new Set(doctorList.map(d => d.branch))];
    const targets = template.branches || [];
    const rank = (branch) => {
      const i = targets.findIndex(b => cleanVal(b.nameContains) && branch.toLowerCase().includes(cleanVal(b.nameContains).toLowerCase()));
      return i >= 0 ? i : targets.length + seen.indexOf(branch);
    };
    doctorList.sort((a, b) => rank(a.branch) - rank(b.branch) || seen.indexOf(a.branch) - seen.indexOf(b.branch));
  }
  const groups = template.groups || [];
  const aptNoCol = template.aptNoColumn;
  const appNoCol = template.appNoColumn;
  const scoreRows = doctorList.map(({ name: doctor, branch, rows: docRows }) => {
    const rowContext = {};
    const groupData = groups.map(group => {
      let gRows = docRows;
      if (group.filterColumn && (group.filterValues && group.filterValues.length > 0 || group.filterValue)) {
        const fvs = group.filterValues && group.filterValues.length > 0 ? group.filterValues.map(v => cleanVal(v).toLowerCase()) : [cleanVal(group.filterValue).toLowerCase()];
        gRows = docRows.filter(r => {
          const val = cleanVal(getMasterValue(r, group.filterColumn)).toLowerCase();
          return fvs.some(fv => val === fv || val.includes(fv));
        });
      }
      const colData = (group.columns || []).map(col => {
        if (col.isCalculated) return { id: col.id, mode: 'cumulative', isCalculated: true, originalCol: col };
        let cRows = gRows;
        if (col.filterColumn && (col.filterValues && col.filterValues.length > 0 || col.filterValue)) {
          const cfvs = col.filterValues && col.filterValues.length > 0 ? col.filterValues.map(v => cleanVal(v).toLowerCase()) : [cleanVal(col.filterValue).toLowerCase()];
          cRows = gRows.filter(r => {
            const val = cleanVal(getMasterValue(r, col.filterColumn)).toLowerCase();
            return cfvs.some(fv => val === fv || val.includes(fv));
          });
        }
        const total = cRows.length;
        const cur = cRows.filter(r => parseSbDate(getMasterValue(r, dateCol)) === targetDate).length;
        let conv = 0;
        if (col.displayMode === 'triple') {
          conv = cRows.filter(r => (parseSafeNum(getMasterValue(r, aptNoCol)) - parseSafeNum(getMasterValue(r, appNoCol))) >= 6).length;
        }
        rowContext[group.id + ':' + col.id + ':cur'] = cur;
        rowContext[group.id + ':' + col.id + ':total'] = total;
        rowContext[group.id + ':' + col.id + ':conv'] = conv;
        return { id: col.id, mode: col.displayMode, cur, total, conv, isCalculated: false, isConsultation: !!col.isConsultation };
      });
      return { groupId: group.id, colData };
    });
    groupData.forEach(gd => {
      gd.colData.forEach(cd => {
        if (!cd.isCalculated) return;
        const col = cd.originalCol;
        cd.cur = evaluateSbFormula(col.formulaCur || col.formula, rowContext);
        cd.total = evaluateSbFormula(col.formula, rowContext);
        cd.conv = evaluateSbFormula(col.formulaConv || col.formula, rowContext);
        rowContext[gd.groupId + ':' + col.id + ':cur'] = cd.cur;
        rowContext[gd.groupId + ':' + col.id + ':total'] = cd.total;
        rowContext[gd.groupId + ':' + col.id + ':conv'] = cd.conv;
      });
    });
    const docBranchName = sectioned ? branch : rowBranch(docRows[0]);
    let branchTarget = 0;
    if (template.branches && template.branches.length > 0 && docBranchName) {
      const matchedBranch = template.branches.find(b => docBranchName.toLowerCase().includes(cleanVal(b.nameContains).toLowerCase()));
      if (matchedBranch) branchTarget = parseSafeNum(matchedBranch.target);
    }
    let docBranchCur = template.branchCurFormula ? evaluateSbFormula(template.branchCurFormula, rowContext) : groupData.reduce((acc, gd) => acc + gd.colData.filter(c => c.isConsultation).reduce((a, c) => a + c.total, 0), 0);
    rowContext['B:CUR'] = docBranchCur;
    const branchActual = branchTarget > 0 ? Math.round(branchTarget * dayN / daysInPeriod) : 0;
    rowContext['B:ACT'] = branchActual;
    rowContext['B:TGT'] = branchTarget;
    return { doctor, docBranchName, groupData, docBranchCur, branchActual, branchTarget, rowContext };
  });
  const sbGrandTotal = scoreRows.reduce((sum, sr) => sum + sr.groupData.reduce((gSum, gd) => gSum + gd.colData.reduce((cSum, cd) => cSum + (cd.total || 0), 0), 0), 0);
  if (doctorList.length > 0 && sbGrandTotal === 0) {
    throw new Error('Scoreboard: every column came out as 0 for all doctors. The Group/Column filter values in this template likely do not match the actual values in this file (e.g. a status or category column) — check the filter values in the Scoreboard designer against this file\'s data.');
  }
  const sbWb = new ExcelJS.Workbook();
  const ws = sbWb.addWorksheet('Score Board');
  let subColCount = 0;
  groups.forEach(g => { subColCount += (g.columns ? g.columns.length : 0); });
  const totalCols = 2 + subColCount + 1;
  const applyStyle = (cell, s) => { if (!s) return; if (s.font) cell.font = s.font; if (s.alignment) cell.alignment = s.alignment; if (s.fill) cell.fill = s.fill; if (s.border) cell.border = s.border; };
  const thinBorder = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
  const medBorder  = { top: { style: 'medium' }, left: { style: 'medium' }, bottom: { style: 'medium' }, right: { style: 'medium' } };
  const subtitleStyle = { font: { bold: true, size: 11 }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAEBD7' } }, border: thinBorder };
  const groupHdrStyle = { font: { bold: true, size: 10 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5DEB3' } }, border: medBorder };
  const subHdrStyle   = { font: { bold: true, size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF9C4' } }, border: thinBorder };
  const cellStyle     = { font: { size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, border: thinBorder };
  const totalStyle    = { font: { bold: true, size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD7E8FA' } }, border: thinBorder };
  const nameStyle     = { font: { bold: true, size: 9 }, alignment: { horizontal: 'left', vertical: 'middle' }, border: thinBorder };
  const branchMergStyle = { font: { bold: true, size: 9 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' } }, border: medBorder };
  const fmtDate = (ds) => { if (!ds) return ''; const p = ds.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; };
  ws.addRow([template.name || 'Scoreboard']);
  ws.mergeCells(1, 1, 1, totalCols);
  applyStyle(ws.getRow(1).getCell(1), { font: { bold: true, size: 13 }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F0E8' } }, border: thinBorder });
  ws.addRow([(template.subtitle || 'Report') + ' - Date: ' + fmtDate(targetDate) + ' / Day ' + dayN]);
  ws.mergeCells(2, 1, 2, totalCols);
  applyStyle(ws.getRow(2).getCell(1), subtitleStyle);
  const r3Values = [null, null];
  groups.forEach(g => { r3Values.push(g.name); for (let i = 1; i < (g.columns?.length || 0); i++) r3Values.push(null); });
  r3Values.push('Branch\n(Cur/Actual/Target)');
  ws.addRow(r3Values);
  const r4Values = sectioned ? ['', ''] : ['S.No', 'Name'];
  groups.forEach(g => { if(g.columns) g.columns.forEach(c => r4Values.push(c.name)); });
  r4Values.push('');
  ws.addRow(r4Values);
  ws.mergeCells(3, 1, 4, 1); ws.mergeCells(3, 2, 4, 2); ws.mergeCells(3, totalCols, 4, totalCols);
  let colCursor = 3;
  groups.forEach(g => { const n = g.columns?.length || 0; if (n > 1) ws.mergeCells(3, colCursor, 3, colCursor + n - 1); colCursor += n; });
  applyStyle(ws.getRow(3).getCell(1), groupHdrStyle); applyStyle(ws.getRow(3).getCell(2), groupHdrStyle); applyStyle(ws.getRow(3).getCell(totalCols), groupHdrStyle);
  applyStyle(ws.getRow(4).getCell(1), subHdrStyle); applyStyle(ws.getRow(4).getCell(2), subHdrStyle); applyStyle(ws.getRow(4).getCell(totalCols), subHdrStyle);
  colCursor = 3;
  groups.forEach(g => { applyStyle(ws.getRow(3).getCell(colCursor), groupHdrStyle); if(g.columns) g.columns.forEach((_, ci) => applyStyle(ws.getRow(4).getCell(colCursor + ci), subHdrStyle)); colCursor += (g.columns?.length || 0); });
  const branchGroups = [];
  scoreRows.forEach(sr => { const last = branchGroups[branchGroups.length - 1]; if (last && last.branchName === sr.docBranchName) last.doctors.push(sr); else branchGroups.push({ branchName: sr.docBranchName, doctors: [sr] }); });
  // Column totals of a set of doctor lines
  const sumContext = (rows) => {
    const ctx = {};
    rows.forEach(sr => {
      Object.keys(sr.rowContext).filter(k => !k.startsWith('B:')).forEach(k => ctx['SUM:' + k] = (ctx['SUM:' + k] || 0) + (sr.rowContext[k] || 0));
      ctx['SUM:B:CUR'] = (ctx['SUM:B:CUR'] || 0) + (sr.docBranchCur || 0);
    });
    return ctx;
  };
  const columnTotals = (ctx) => groups.flatMap(g => (g.columns || []).map(col => fmtCell({ mode: col.isCalculated ? 'cumulative' : col.displayMode, cur: ctx['SUM:'+g.id+':'+col.id+':cur']||0, total: ctx['SUM:'+g.id+':'+col.id+':total']||0, conv: ctx['SUM:'+g.id+':'+col.id+':conv']||0 })));
  // Consultation columns added together, shown under the branch name on each branch's Total line
  const allColumns = groups.flatMap(g => (g.columns || []).map(col => ({ key: g.id + ':' + col.id, col })));
  const flagged = allColumns.filter(c => c.col.isConsultation);
  const consultation = flagged.length ? flagged : allColumns.filter(c => c.col.displayMode === 'triple');
  const consultTotal = (ctx) => {
    const add = (part) => consultation.reduce((a, c) => a + (ctx['SUM:' + c.key + ':' + part] || 0), 0);
    return fmtCell({ mode: 'triple', cur: add('cur'), total: add('total'), conv: add('conv') });
  };
  let excelRowIdx = 5; let sNo = 1;
  branchGroups.forEach(bg => {
    if (sectioned) sNo = 1;
    const branchStartRow = excelRowIdx;
    const bCur = bg.doctors.reduce((a, sr) => a + (sr.docBranchCur || 0), 0);
    const bAct = bg.doctors[0]?.branchActual || 0, bTgt = bg.doctors[0]?.branchTarget || 0;
    bg.doctors.forEach(sr => {
      const rowVals = [sNo++, sr.doctor];
      sr.groupData.forEach(gd => gd.colData.forEach(cd => rowVals.push(fmtCell(cd))));
      rowVals.push('');
      const dataRow = ws.addRow(rowVals);
      dataRow.eachCell((cell, colNum) => { if (colNum === 2) applyStyle(cell, nameStyle); else if (colNum !== totalCols) applyStyle(cell, cellStyle); });
      excelRowIdx++;
    });
    const branchCell = ws.getRow(branchStartRow).getCell(totalCols);
    branchCell.value = (bg.branchName || '—') + '\n(' + bCur + ')(' + bAct + ')(' + bTgt + ')';
    applyStyle(branchCell, branchMergStyle);
    if (bg.doctors.length > 1) ws.mergeCells(branchStartRow, totalCols, excelRowIdx - 1, totalCols);
    if (!sectioned) return;
    // keep the three-line branch name readable when the branch has only a few doctors
    if (bg.doctors.length < 4) for (let r = branchStartRow; r < excelRowIdx; r++) ws.getRow(r).height = Math.ceil(52 / bg.doctors.length);
    const ctx = sumContext(bg.doctors);
    const branchTotal = ws.addRow(['Total', '', ...columnTotals(ctx), consultTotal(ctx)]);
    ws.mergeCells(excelRowIdx, 1, excelRowIdx, 2);
    branchTotal.eachCell(cell => applyStyle(cell, totalStyle));
    excelRowIdx++;
  });
  const fCtx = sumContext(scoreRows);
  branchGroups.forEach(bg => {
     fCtx['SUM:B:ACT'] = (fCtx['SUM:B:ACT'] || 0) + (bg.doctors[0]?.branchActual || 0);
     fCtx['SUM:B:TGT'] = (fCtx['SUM:B:TGT'] || 0) + (bg.doctors[0]?.branchTarget || 0);
  });
  let fCur = template.branchFooterCurFormula ? evaluateSbFormula(template.branchFooterCurFormula, fCtx) : fCtx['SUM:B:CUR'];
  let fTot = template.branchFooterTotalFormula ? evaluateSbFormula(template.branchFooterTotalFormula, fCtx) : fCtx['SUM:B:ACT'];
  let fConv = template.branchFooterConvFormula ? evaluateSbFormula(template.branchFooterConvFormula, fCtx) : fCtx['SUM:B:TGT'];
  const footer = '(' + fCur + ')(' + fTot + ')(' + fConv + ')';
  if (sectioned) {
    // each branch already has its own column totals; the last line is the all-branch Cur/Actual/Target
    ws.addRow([]);
    const grand = ws.addRow([...Array(totalCols - 2).fill(''), 'Total', footer]);
    for (let c = 1; c <= totalCols; c++) applyStyle(grand.getCell(c), { font: { bold: true, size: 11 }, alignment: { horizontal: 'center', vertical: 'middle' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD6DCE4' } } });
    ws.getRow(4).height = 76;
    ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  } else {
    const totRow = ws.addRow(['', 'Total', ...columnTotals(fCtx), footer]); totRow.eachCell(cell => applyStyle(cell, totalStyle));
  }
  ws.getColumn(1).width = 6; ws.getColumn(2).width = sectioned ? 26 : 22;
  for (let i = 3; i < totalCols; i++) ws.getColumn(i).width = sectioned ? 11 : 13;
  ws.getColumn(totalCols).width = sectioned ? 28 : 20;
  return await sbWb.xlsx.writeBuffer();
};

export const generateFitnessScoreboardReport = async (masterData, template) => {
  const fsBranchCol   = cleanFieldName(template.branchCol   || '');
  const fsClientCol   = cleanFieldName(template.clientCol   || '');
  const fsTimeCol     = cleanFieldName(template.timeCol     || '');
  const fsCategoryCol = cleanFieldName(template.categoryCol || '');
  const fsDateCol     = cleanFieldName(template.dateCol     || '');
  const fsTimeSlots   = template.timeSlots  || [];
  const fsPeriods     = template.periods    || [];
  // Support both old single-string and new array prefix formats
  const fsAltPrefixes = (
    Array.isArray(template.alternateDayPrefixes) ? template.alternateDayPrefixes :
    template.alternateDayPrefix ? [template.alternateDayPrefix] : ['3/']
  ).map(p => p.toLowerCase());
  const fsDlyPrefixes = (
    Array.isArray(template.dailyDayPrefixes) ? template.dailyDayPrefixes :
    template.dailyDayPrefix ? [template.dailyDayPrefix] : ['5/']
  ).map(p => p.toLowerCase());
  const fsTitle       = template.reportTitle || 'Fitness report';

  const parseHHMM = (s) => {
    if (!s) return 0;
    const [h, m] = String(s).split(':').map(Number);
    return ((h || 0) * 60 + (m || 0)) * 60000;
  };

  const fsDateKey = (rawVal) => {
    const d = parseReportDate(rawVal);
    if (!d || isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };

  // Pre-filter helper
  const fsEvalFilter = (val, operator, conditionVals = []) => {
    const tv = String(val ?? '').replace(/[\[\]]/g, '').toLowerCase().trim();
    const cvs = (conditionVals || []).map(v => String(v || '').replace(/[\[\]]/g, '').toLowerCase().trim());
    if (operator === '==')          return cvs.length ? cvs.some(c => tv === c) : true;
    if (operator === '!=')          return cvs.length ? cvs.every(c => tv !== c) : true;
    if (operator === 'contains')    return cvs.length ? cvs.some(c => tv.includes(c)) : true;
    if (operator === 'not_contains') return cvs.length ? cvs.every(c => !tv.includes(c)) : true;
    if (operator === 'between') {
      const n = parseFloat(tv);
      return !isNaN(n) && n >= parseFloat(cvs[0] || '-Infinity') && n <= parseFloat(cvs[1] || 'Infinity');
    }
    return true;
  };

  // Apply pre-filters to master data
  let fsMasterData = [...masterData];
  (template.preFilters || []).forEach(f => {
    if (!f.conditionCol) return;
    const col = cleanFieldName(f.conditionCol);
    fsMasterData = fsMasterData.filter(r => fsEvalFilter(getMasterValue(r, col), f.operator, f.conditionVals));
  });

  // Collect unique branches in order of appearance (from pre-filtered data)
  const fsBranchOrder = [];
  const fsBranchSeen  = new Set();
  fsMasterData.forEach(r => {
    const b = String(getMasterValue(r, fsBranchCol) || '').trim();
    if (b && !fsBranchSeen.has(b)) { fsBranchOrder.push(b); fsBranchSeen.add(b); }
  });

  // Step 1: find the global max date across the entire pre-filtered dataset
  let fsGlobalMaxDk = '';
  if (fsDateCol) {
    fsMasterData.forEach(row => {
      const dk = fsDateKey(getMasterValue(row, fsDateCol));
      if (dk && dk > fsGlobalMaxDk) fsGlobalMaxDk = dk;
    });
  }

  // Step 2: build lookup with plain row counters (no deduplication)
  // key = "branch|||periodId|||slotId|||type" → { total: number, currentCount: number }
  const fsLookup = {};
  fsMasterData.forEach(row => {
    const branch   = String(getMasterValue(row, fsBranchCol)   || '').trim();
    const category = String(getMasterValue(row, fsCategoryCol) || '').trim().toLowerCase();
    const rawTime  = getMasterValue(row, fsTimeCol);
    const rawDate  = getMasterValue(row, fsDateCol);
    if (!branch || !fsBranchCol || !fsCategoryCol || !fsTimeCol) return;

    let timeMs = parseTimeValue(rawTime);
    if (timeMs === null) return;
    // Normalize to time-of-day ms (0–86399999).
    // parseTimeValue returns raw Excel serial (e.g. 45799.25) unchanged for datetime
    // cells (number >= 1), which is far smaller than slot thresholds in ms.
    // For datetime strings it returns a Unix timestamp (>> 86400000).
    const _rawNum = typeof rawTime === 'number' ? rawTime : Number(rawTime);
    if (!isNaN(_rawNum) && _rawNum >= 1) {
      timeMs = (_rawNum % 1) * 86400000;
    } else if (timeMs >= 86400000) {
      const _td = new Date(timeMs);
      timeMs = _td.getHours() * 3600000 + _td.getMinutes() * 60000 + _td.getSeconds() * 1000;
    }

    const matchedPeriod = fsPeriods.find(p => category.includes((p.keyword || '').toLowerCase()));
    if (!matchedPeriod) return;

    let fsType = null;
    if (fsAltPrefixes.some(p => category.includes(p))) fsType = 'A';
    else if (fsDlyPrefixes.some(p => category.includes(p))) fsType = 'D';
    if (!fsType) return;

    const matchedSlot = fsTimeSlots.find(ts => {
      const fromMs = parseHHMM(ts.from);
      const toMs   = parseHHMM(ts.to);
      return timeMs >= fromMs && timeMs < toMs;
    });
    if (!matchedSlot) return;

    const dk = fsDateKey(rawDate);
    const isCurrentDate = dk && dk === fsGlobalMaxDk;

    const key = `${branch}|||${matchedPeriod.id}|||${matchedSlot.id}|||${fsType}`;
    if (!fsLookup[key]) fsLookup[key] = { total: 0, currentCount: 0 };
    fsLookup[key].total += 1;
    if (isCurrentDate) fsLookup[key].currentCount += 1;
  });

  const fsCellValue = (branch, periodId, slotId, type) => {
    const key = `${branch}|||${periodId}|||${slotId}|||${type}`;
    const cell = fsLookup[key];
    if (!cell || cell.total === 0) return '0(0)';
    return `${cell.currentCount}(${cell.total})`;
  };

  // Apply post-filters to branch list
  let fsFilteredBranches = [...fsBranchOrder];
  (template.postFilters || []).forEach(f => {
    if (!(f.conditionVals || []).length) return;
    fsFilteredBranches = fsFilteredBranches.filter(branch =>
      fsEvalFilter(branch, f.operator, f.conditionVals)
    );
  });
  if (template.hideEmptyBranches) {
    fsFilteredBranches = fsFilteredBranches.filter(branch =>
      fsPeriods.some(period =>
        fsTimeSlots.some(ts =>
          fsCellValue(branch, period.id, ts.id, 'A') !== '0(0)' ||
          fsCellValue(branch, period.id, ts.id, 'D') !== '0(0)'
        )
      )
    );
  }

  // Format title date from the global max date already computed above
  let fsTitleDateStr = '';
  if (fsGlobalMaxDk) {
    const [gy, gm, gd] = fsGlobalMaxDk.split('-').map(Number);
    fsTitleDateStr = `${String(gd).padStart(2,'0')}/${String(gm).padStart(2,'0')}/${gy}`;
  }
  const fsTitleFinal = fsTitleDateStr ? `${fsTitle} - ${fsTitleDateStr}` : fsTitle;

  // Build workbook
  const fsWb = new ExcelJS.Workbook();
  const fsWs = fsWb.addWorksheet('Fitness Scoreboard');

  const TOTAL_COLS = 2 + fsTimeSlots.length * 2;

  const thin   = { top: { style: 'thin' },   left: { style: 'thin' },   bottom: { style: 'thin' },   right: { style: 'thin' }   };
  const medium = { top: { style: 'medium' },  left: { style: 'medium' },  bottom: { style: 'medium' },  right: { style: 'medium' }  };

  const applyFsStyle = (cell, s) => {
    if (!s) return;
    if (s.font)      cell.font      = s.font;
    if (s.alignment) cell.alignment = s.alignment;
    if (s.fill)      cell.fill      = s.fill;
    if (s.border)    cell.border    = s.border;
  };

  // Dark blue title
  const titleStyle = {
    font:      { bold: true, size: 14, color: { argb: 'FFFFFFFF' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    fill:      { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A237E' } },
    border:    medium,
  };
  // Green header rows (same green for both row 2 and row 3)
  const hdrStyle = {
    font:      { bold: true, size: 10, color: { argb: 'FFFFFFFF' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    fill:      { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E7D32' } },
    border:    thin,
  };
  // No fill for data cells — only borders
  const branchStyle = {
    font:      { bold: true, size: 10 },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border:    medium,
  };
  const periodStyle = {
    font:      { bold: true, size: 9 },
    alignment: { horizontal: 'left', vertical: 'middle' },
    border:    thin,
  };
  const cellStyle = {
    font:      { size: 9 },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border:    thin,
  };

  // Row 1: Title with date
  const titleRow = fsWs.addRow([fsTitleFinal, ...Array(TOTAL_COLS - 1).fill(null)]);
  fsWs.mergeCells(1, 1, 1, TOTAL_COLS);
  applyFsStyle(titleRow.getCell(1), titleStyle);
  titleRow.height = 28;

  // Row 2: Header (Branch | Period | slot labels merged over A+D)
  const hdrVals = ['Branch', 'Period'];
  fsTimeSlots.forEach(ts => { hdrVals.push(ts.label); hdrVals.push(null); });
  const hdrRow = fsWs.addRow(hdrVals);
  hdrRow.height = 22;
  applyFsStyle(hdrRow.getCell(1), hdrStyle);
  applyFsStyle(hdrRow.getCell(2), hdrStyle);
  fsTimeSlots.forEach((_, si) => {
    const col = 3 + si * 2;
    applyFsStyle(hdrRow.getCell(col),     hdrStyle);
    applyFsStyle(hdrRow.getCell(col + 1), hdrStyle);
    if (TOTAL_COLS >= col + 1) fsWs.mergeCells(2, col, 2, col + 1);
  });

  // Row 3: Sub-header A | D — same green as row 2
  const subVals = [null, null];
  fsTimeSlots.forEach(() => { subVals.push('A'); subVals.push('D'); });
  const subRow = fsWs.addRow(subVals);
  subRow.height = 18;
  applyFsStyle(subRow.getCell(1), hdrStyle);
  applyFsStyle(subRow.getCell(2), hdrStyle);
  fsTimeSlots.forEach((_, si) => {
    applyFsStyle(subRow.getCell(3 + si * 2),     hdrStyle);
    applyFsStyle(subRow.getCell(3 + si * 2 + 1), hdrStyle);
  });

  // Data rows
  let excelDataRow = 4; // 1-indexed, rows 1-3 used above
  fsFilteredBranches.forEach(branch => {
    // Determine which period rows to emit (respecting hideEmptyRows)
    const visiblePeriods = fsPeriods.filter(period => {
      if (!template.hideEmptyRows) return true;
      return fsTimeSlots.some(ts =>
        fsCellValue(branch, period.id, ts.id, 'A') !== '0(0)' ||
        fsCellValue(branch, period.id, ts.id, 'D') !== '0(0)'
      );
    });
    if (visiblePeriods.length === 0) return;

    const branchStartRow = excelDataRow;
    const branchEndRow   = excelDataRow + visiblePeriods.length - 1;

    visiblePeriods.forEach((period, pIdx) => {
      const rowVals = [pIdx === 0 ? branch : null, period.label];
      fsTimeSlots.forEach(ts => {
        rowVals.push(fsCellValue(branch, period.id, ts.id, 'A'));
        rowVals.push(fsCellValue(branch, period.id, ts.id, 'D'));
      });
      const dataRow = fsWs.addRow(rowVals);
      dataRow.height = 18;
      applyFsStyle(dataRow.getCell(1), branchStyle);
      applyFsStyle(dataRow.getCell(2), periodStyle);
      fsTimeSlots.forEach((_, si) => {
        applyFsStyle(dataRow.getCell(3 + si * 2),     cellStyle);
        applyFsStyle(dataRow.getCell(3 + si * 2 + 1), cellStyle);
      });
      excelDataRow++;
    });

    // Merge branch column across visible period rows
    if (visiblePeriods.length > 1) fsWs.mergeCells(branchStartRow, 1, branchEndRow, 1);
  });

  // Column widths
  fsWs.getColumn(1).width = 20;
  fsWs.getColumn(2).width = 14;
  fsTimeSlots.forEach((_, si) => {
    fsWs.getColumn(3 + si * 2).width     = 10;
    fsWs.getColumn(3 + si * 2 + 1).width = 10;
  });

  return await fsWb.xlsx.writeBuffer();
};
