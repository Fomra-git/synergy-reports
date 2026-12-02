// One pass of the daily automation. All outside services are passed in, so it can be tested without them.
import fs from 'node:fs';
import path from 'node:path';
import { readMasterRows, generateScoreboardReport, generateFitnessScoreboardReport } from '../src/utils/scoreboardReports.js';
import { buildDoctorDailyWorkbook } from '../src/utils/doctorDailyEngagement.js';
import { buildDoctorEngagementWorkbook } from '../src/utils/doctorEngagement.js';
import { buildDailyPatientMasterWorkbook } from '../src/utils/dailyPatientMaster.js';
import { buildAllDoctorsScheduleWorkbook } from '../src/utils/consultationSchedule.js';
import { createTemplateReports } from '../src/utils/templateReports.js';
import { getSecondaryFiles, mergeMultiFileData } from '../src/utils/multiFileMerge.js';
import { DEFAULT_AUTOMATION, filesNeeded, branchNameError, recipientsFor, reportUsesBranch } from '../src/utils/automationShared.js';

export const MAX_ATTEMPTS = 3;
const SETTLE_MS = 2 * 60 * 1000; // a file must be unchanged this long, so a half-synced upload is not read
const pad = (n) => String(n).padStart(2, '0');
export const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// The master file(s) of one report inside today's folder. Never guesses between files when no name filter is set.
export function findMasterFiles(folder, count, matches = [], now = Date.now()) {
  const files = fs.readdirSync(folder, { withFileTypes: true })
    .filter(f => f.isFile() && /\.(xlsx|xls|csv)$/i.test(f.name) && !f.name.startsWith('~$'))
    .map(f => {
      const full = path.join(folder, f.name);
      const { mtimeMs, size } = fs.statSync(full);
      return { name: f.name, full, mtimeMs, size };
    });
  const picked = [];
  for (let i = 0; i < count; i++) {
    const match = String(matches[i] || '').trim().toLowerCase();
    if (!match && count > 1) return { error: `This report needs ${count} files. Set a file name filter for each on the Automation page.` };
    const found = files.filter(f => f.name.toLowerCase().includes(match) && !picked.includes(f)).sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (!found.length) return { waiting: match ? `Waiting for a file whose name contains "${matches[i]}"` : 'Waiting for the master file' };
    if (!match && found.length > 1) return { error: `${found.length} Excel files are in the folder. Set a file name filter on the Automation page.` };
    if (!found[0].size || now - found[0].mtimeMs < SETTLE_MS) return { waiting: `Waiting for "${found[0].name}" to finish uploading` };
    picked.push(found[0]);
  }
  return { files: picked };
}

// These builders return an "empty" workbook instead of failing; such a file must not be sent.
const DOCTOR_BUILDERS = {
  doctor_daily_engagement: [buildDoctorDailyWorkbook, 'doctors'],
  doctor_engagement: [buildDoctorEngagementWorkbook, 'doctors'],
  daily_patient_master: [buildDailyPatientMasterWorkbook, 'days'],
};

// settings: the report's automation settings; renderChart: draws chart images (see chart.mjs)
export async function generateReport(template, filePaths, { settings = {}, renderChart = async () => null } = {}) {
  const [primary, ...others] = filePaths.map(p => readMasterRows(fs.readFileSync(p)));
  if (!primary.length) throw new Error('The master file has no data rows.');
  if (DOCTOR_BUILDERS[template.type]) {
    const [build, list] = DOCTOR_BUILDERS[template.type];
    // a second file of Daily Doctor Engagement is the separate unavailability / leave file
    const all = primary.concat(...others.map(file => file.map(r => ({ ...r, __unavail: true }))));
    const { buffer, report } = await build(all, template, '');
    if (!report[list].length) throw new Error('No data for this report in the file. Check the column mapping and filters in the template.');
    return Buffer.from(buffer);
  }
  const extra = getSecondaryFiles(template);
  const rows = extra.length ? mergeMultiFileData(primary, extra, others, template.firstFileLabel) : primary;
  if (template.type === 'scoreboard') return Buffer.from(await generateScoreboardReport(rows, template));
  if (template.type === 'fitness_scoreboard') return Buffer.from(await generateFitnessScoreboardReport(rows, template));
  if (template.type === 'consultation_schedule') {
    const { buffer, doctors } = await buildAllDoctorsScheduleWorkbook(rows, template, settings.doctors || []);
    if (!doctors.length) throw new Error('No appointments for any selected doctor in the file. Check the doctor names, column mapping and keywords.');
    return Buffer.from(buffer);
  }
  // Pivot, Multi-table and Visual Mapping
  const { buffer, rowCount } = await createTemplateReports({ masterData: rows, templates: [template], renderChart }).generate(template);
  if (!rowCount) throw new Error('The report has no rows. Check that the right file was uploaded, and the template columns and filters.');
  return Buffer.from(buffer);
}

/**
 * options: { driveFolder, config, getTemplate(id), whatsapp: { upload, send }, renderChart, state, saveState(), log(), now, ignoreTime, dryRun }
 * Folders: <driveFolder>/<date>/<branch>/ holds the uploaded files, .../<branch>/Reports/ the generated ones.
 * Every enabled report runs once per branch it applies to. With no branches configured, the dated folder is used.
 * Returns { date, reports: { "templateId" or "templateId|branchId": { name, state, message } } }.
 */
export async function runOnce({ driveFolder, config, getTemplate, whatsapp, renderChart, state, saveState, log, now = new Date(), ignoreTime = false, dryRun = false }) {
  const cfg = { ...DEFAULT_AUTOMATION, ...config };
  const date = dateKey(now);
  // The root must already exist: if Google Drive is not running, do not create a look-alike folder on the local disk.
  if (!fs.existsSync(driveFolder)) throw new Error(`Drive folder not found: ${driveFolder}. Is Google Drive for desktop running and signed in?`);
  const dayFolder = path.join(driveFolder, date);
  const ensureFolder = (dir) => { if (!fs.existsSync(dir)) { fs.mkdirSync(dir); log(`Created folder ${dir}`); } };
  ensureFolder(dayFolder);
  const branches = cfg.branches || [];
  branches.forEach((b, i) => {
    const problem = branchNameError(b.name, branches.slice(0, i).map(x => x.name));
    if (problem) throw new Error(problem);
    ensureFolder(path.join(dayFolder, b.name.trim()));
  });

  const result = { date, reports: {} };
  const [h, m] = String(cfg.runTime).split(':').map(Number);
  const due = ignoreTime || now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
  const today = (state[date] ||= {});

  const jobs = Object.entries(cfg.reports || {}).filter(([, s]) => s.enabled).flatMap(([id, settings]) => (
    branches.length
      ? branches.filter(b => reportUsesBranch(settings, b)).map(branch => ({ id, settings, branch, key: `${id}|${branch.id}` }))
      : [{ id, settings, branch: null, key: id }]
  ));
  const templates = new Map(); // each template is read once, however many branches use it
  const loadTemplate = async (id) => { if (!templates.has(id)) templates.set(id, await getTemplate(id)); return templates.get(id); };

  for (const { id, settings, branch, key } of jobs) {
    const entry = (today[key] ||= { sent: {}, attempts: {} });
    const folder = branch ? path.join(dayFolder, branch.name.trim()) : dayFolder;
    const label = () => [entry.name || id, branch?.name.trim()].filter(Boolean).join(' - ');
    const set = (status, message) => {
      const name = label();
      result.reports[key] = { name, state: status, message };
      log(`${name}: ${status} - ${message}`);
    };
    try {
      if (entry.done && !dryRun) { result.reports[key] = entry.done; continue; }
      if (!due) { set('waiting', `Scheduled for ${cfg.runTime}`); continue; }
      const template = await loadTemplate(id);
      if (!template) { set('error', 'Template was deleted. Open the Automation page and click Save Settings.'); continue; }
      entry.name = template.name || 'Report';

      const found = findMasterFiles(folder, filesNeeded(template, settings.fileMatches), settings.fileMatches, now.getTime());
      if (!found.files) { set(found.error ? 'error' : 'waiting', found.error || found.waiting); continue; }

      const buffer = await generateReport(template, found.files.map(f => f.full), { settings, renderChart });
      const filename = `${label().replace(/[^a-zA-Z0-9]+/g, '_')}_${date}.xlsx`;
      const outDir = path.join(folder, 'Reports');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, filename), buffer);

      const recipients = recipientsFor(settings, branch);
      if (dryRun) { set('generated', `Dry run: saved ${filename}; nothing sent to ${recipients.length} number(s).`); continue; }

      const pending = recipients.filter(to => !entry.sent[to] && (entry.attempts[to] || 0) < MAX_ATTEMPTS);
      const errors = [];
      if (pending.length) {
        const mediaId = await whatsapp.upload(buffer, filename);
        for (const to of pending) {
          entry.attempts[to] = (entry.attempts[to] || 0) + 1;
          saveState();
          try {
            const messageId = await whatsapp.send({ to, mediaId, filename, template: cfg.whatsappTemplate, language: cfg.whatsappLanguage, reportName: label(), date: date.split('-').reverse().join('/') });
            entry.sent[to] = messageId || true;
          } catch (err) { errors.push(`${to}: ${err.message}`); }
          saveState();
        }
      }
      const sent = recipients.filter(to => entry.sent[to]).length;
      const retry = recipients.some(to => !entry.sent[to] && (entry.attempts[to] || 0) < MAX_ATTEMPTS);
      if (!recipients.length) set('saved', `Saved ${filename}. No WhatsApp numbers set.`);
      else set(sent === recipients.length ? 'sent' : retry ? 'retrying' : 'failed', `Accepted by WhatsApp for ${sent} of ${recipients.length} number(s).${errors.length ? ` ${errors.join(' | ')}` : ''}`);
      if (!retry) { entry.done = result.reports[key]; saveState(); }
    } catch (err) { set('error', err.message); }
  }
  return result;
}
