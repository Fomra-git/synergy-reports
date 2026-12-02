// Daily report automation. Windows Task Scheduler runs this every 15 minutes (see README.md).
//   node automation/run.mjs              normal pass: create today's folder, send what is due
//   node automation/run.mjs --dry-run    generate and save reports now, send nothing
//   node automation/run.mjs --now        ignore the send time
//   node automation/run.mjs --retry      try today's failed numbers again
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { runOnce, dateKey } from './job.mjs';
import { uploadDocument, sendReport } from './whatsapp.mjs';
import { renderChart } from './chart.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const log = (msg) => {
  const line = `${new Date().toLocaleString('en-IN')}  ${msg}`;
  console.log(line);
  fs.mkdirSync(path.join(here, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(here, 'logs', `${dateKey(new Date())}.log`), `${line}\n`);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

const lockFile = path.join(here, 'run.lock');
const stateFile = path.join(here, 'state.json');

async function main() {
  const local = readJson(path.join(here, 'config.json'));
  const wa = { apiVersion: 'v23.0', ...local.whatsapp };
  if (!local.driveFolder) throw new Error('config.json: driveFolder is missing.');
  if (!dryRun && (!wa.phoneNumberId || !wa.accessToken)) throw new Error('config.json: whatsapp.phoneNumberId and whatsapp.accessToken are required.');
  initializeApp({ credential: cert(readJson(path.resolve(here, local.serviceAccountFile || 'service-account.json'))) });
  const db = getFirestore();

  // A damaged state file must stop the run: starting empty could send today's reports a second time.
  const state = fs.existsSync(stateFile) ? readJson(stateFile) : {};
  Object.keys(state).sort().slice(0, -30).forEach(k => delete state[k]);
  const saveState = () => {
    if (dryRun) return;
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  if (args.has('--retry')) {
    Object.values(state[dateKey(new Date())] || {}).forEach(e => { delete e.done; e.attempts = {}; });
    saveState();
  }

  const status = db.doc('automation/status');
  try {
    const config = (await db.doc('automation/config').get()).data() || {};
    const result = await runOnce({
      driveFolder: local.driveFolder, config, state, saveState, log, renderChart, dryRun, ignoreTime: dryRun || args.has('--now'),
      getTemplate: async (id) => { const s = await db.doc(`templates/${id}`).get(); return s.exists ? { id, ...s.data() } : null; },
      whatsapp: { upload: (buffer, filename) => uploadDocument(wa, buffer, filename), send: (message) => sendReport(wa, message) },
    });
    saveState();
    if (!dryRun) await status.set({ ...result, checkedAt: new Date().toISOString(), error: '' });
  } catch (err) {
    if (!dryRun) await status.set({ checkedAt: new Date().toISOString(), error: err.message }, { merge: true }).catch(() => {});
    throw err;
  }
}

// Only one run at a time; a lock left by a crashed run expires after 20 minutes.
try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 20 * 60 * 1000) fs.rmSync(lockFile); } catch { /* no lock */ }
let locked = false;
try {
  fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
  locked = true;
  await main();
} catch (err) {
  if (!locked && err.code === 'EEXIST') log('Another run is still in progress; skipping.');
  else { log(`ERROR: ${err.message}`); process.exitCode = 1; }
} finally {
  if (locked) fs.rmSync(lockFile, { force: true });
}
