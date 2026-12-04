// Settings shared by the Automation admin page and the daily job in /automation.
import { getSecondaryFiles } from './multiFileMerge.js';

// Report types and their labels. The daily job can generate every one of them.
const TYPE_LABELS = {
  pivot: 'Pivot',
  multi_table: 'Multi-table',
  consultation_schedule: 'Doctor Schedule',
  scoreboard: 'Score Board',
  fitness_scoreboard: 'Fitness Scoreboard',
  doctor_daily_engagement: 'Daily Doctor Engagement',
  doctor_engagement: 'Doctor Engagement',
  daily_patient_master: 'Daily Patient Master',
};
// Any other template is a Visual Mapping one (the same rule as the Generate Report page).
export const reportTypeLabel = (template) => (Object.hasOwn(TYPE_LABELS, template?.type || '') ? TYPE_LABELS[template.type] : 'Visual Mapping');
// "Dr A, Dr B" (commas, semicolons or new lines) -> ['Dr A', 'Dr B']
export const parseNames = (text) => [...new Set(String(text ?? '').split(/[\n,;]+/).map(s => s.trim()).filter(Boolean))];

// The Excel files one report reads from a branch folder, each with its own "file name contains" filter.
// Daily Doctor Engagement can take a separate leave file; it is used only when that second filter is filled in.
export function fileSlots(template) {
  const extra = getSecondaryFiles(template).length;
  if (extra) return Array.from({ length: 1 + extra }, (_, i) => ({ label: `File ${i + 1} name contains`, optional: false }));
  const master = { label: 'Master file name contains (optional)', optional: false };
  return template?.type === 'doctor_daily_engagement' ? [master, { label: 'Leave file name contains (optional)', optional: true }] : [master];
}
// How many files must be found, given the filters the admin entered.
export const filesNeeded = (template, matches = []) => fileSlots(template).filter((slot, i) => !slot.optional || String(matches[i] || '').trim()).length;
// One sub-folder per branch is created inside each dated Drive folder.
export const DEFAULT_BRANCHES = [
  { id: 'adayar', name: 'Adayar', recipients: [] },
  { id: 'anna_nagar', name: 'Anna Nagar', recipients: [] },
  { id: 't_nagar', name: 'T Nagar', recipients: [] },
  { id: 'mogappair', name: 'Mogappair', recipients: [] },
  { id: 'vepery', name: 'Vepery', recipients: [] },
];
export const DEFAULT_AUTOMATION = { runTime: '09:00', whatsappTemplate: 'daily_report', whatsappLanguage: 'en', branches: DEFAULT_BRANCHES, reports: {} };

// Why a branch name cannot be used as a folder name ('' when it is fine). "others" = the other branch names.
export function branchNameError(name, others = []) {
  const n = String(name ?? '').trim();
  if (!n) return 'Every branch needs a name.';
  if (/[\\/:*?"<>|]/.test(n) || /\.$/.test(n)) return `"${n}" cannot be used as a folder name.`;
  if (n.toLowerCase() === 'reports') return '"Reports" is reserved for the generated files.';
  if (others.some(o => String(o).trim().toLowerCase() === n.toLowerCase())) return `Branch "${n}" is listed twice.`;
  return '';
}

// Numbers that get one report of one branch: the report's own numbers (all its branches) plus the branch's numbers.
export const recipientsFor = (report, branch) => [...new Set([...(report?.recipients || []), ...(branch?.recipients || [])])];
export const reportUsesBranch = (report, branch) => !(report?.excludedBranches || []).includes(branch.id);
// Score Boards can be merged: one file for all selected branches, sent to the report's own numbers only
// (a branch's numbers must not receive the other branches' figures).
export const isCombined = (template, report, branches = []) => template?.type === 'scoreboard' && !!report?.combineBranches && branches.length > 0;

// "98765 43210" -> "919876543210" (WhatsApp wants country code + number, digits only). Returns '' when invalid.
export function normalizePhone(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\+?[\d\s()-]+$/.test(text)) return '';
  let d = text.replace(/\D/g, '');
  if (!text.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else {
      d = d.replace(/^0(?=\d{10}$)/, '');
      if (d.length === 10) d = `91${d}`;
    }
  }
  return d.length >= 11 && d.length <= 15 ? d : '';
}

// Numbers separated by new lines, commas or semicolons.
export function parseRecipients(text) {
  const valid = [], invalid = [];
  String(text ?? '').split(/[\n,;]+/).map(s => s.trim()).filter(Boolean).forEach(item => {
    const n = normalizePhone(item);
    if (!n) invalid.push(item); else if (!valid.includes(n)) valid.push(n);
  });
  return { valid, invalid };
}
