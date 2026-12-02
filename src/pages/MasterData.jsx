import React, { useState, useEffect, useRef, useCallback } from 'react';
import { db } from '../firebase/config';
import {
  collection, getDocs, addDoc, doc, setDoc, deleteDoc, query, orderBy, serverTimestamp
} from 'firebase/firestore';
import XLSX from '../utils/xlsxSafe';
import { saveAs } from 'file-saver';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getDailyPatientOptions, buildDailyPatientMasterWorkbook } from '../utils/dailyPatientMaster';
import {
  Database, FilePlus2, Layers, Files, Plus, Trash2, Save, ArrowLeft, Upload, Loader2,
  Download, CheckCircle2, AlertCircle, FileSpreadsheet, X, Pencil, ClipboardList
} from 'lucide-react';

// ───────────────────────────── helpers ─────────────────────────────
const uid = () => Math.random().toString(36).slice(2, 10);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const CHUNK_CHARS = 250000; // keeps every Firestore doc well under the 1 MB limit

const newFormat = () => ({
  name: '',
  description: '',
  mode: 'join', // join = one row per row of the first source, other sources looked up by key; append = rows of all sources stacked
  sources: [{ id: uid(), label: 'Source 1', keyCol: '' }],
  columns: [],
});

async function readFileRows(file) {
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { defval: '' });
}

async function readHeaders(file) {
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  return (rows[0] || []).map(h => String(h).trim()).filter(Boolean);
}

// Case/space/punctuation-insensitive column lookup (same spirit as the other report generators).
function makeGetter(row) {
  const map = new Map();
  Object.keys(row).forEach(k => { const n = norm(k); if (!map.has(n)) map.set(n, k); });
  return (col) => {
    if (!col) return '';
    if (row[col] !== undefined) return row[col];
    const k = map.get(norm(col));
    return k !== undefined ? row[k] : '';
  };
}

// filesBySource: { [sourceId]: File[] }  →  { columns: string[], rows: any[][], warnings: string[] }
async function buildMasterRows(format, filesBySource, onProgress) {
  const warnings = [];
  const srcRows = {};
  for (const s of format.sources) {
    const rows = [];
    for (const f of filesBySource[s.id] || []) {
      onProgress?.(`Reading ${s.label}: ${f.name}…`);
      rows.push(...await readFileRows(f));
    }
    srcRows[s.id] = rows.map(r => ({ r, get: makeGetter(r) }));
  }
  const columns = format.columns.map(c => c.name);
  const out = [];

  if (format.mode === 'append') {
    format.sources.forEach(s => {
      const cols = format.columns.map(c => (c.sourceId === s.id ? c : null));
      srcRows[s.id].forEach(({ get }) => {
        out.push(cols.map(c => (c ? get(c.sourceCol) : '')));
      });
    });
    return { columns, rows: out, warnings };
  }

  // join mode
  const [base, ...others] = format.sources;
  if (!base.keyCol) throw new Error(`Set the key column for "${base.label}" in the format.`);
  const lookups = {};
  others.forEach(s => {
    if (!s.keyCol) throw new Error(`Set the key column for "${s.label}" in the format.`);
    const m = new Map();
    srcRows[s.id].forEach(({ get }) => {
      const k = norm(get(s.keyCol));
      if (k && !m.has(k)) m.set(k, get);
    });
    lookups[s.id] = m;
  });
  const missed = {};
  srcRows[base.id].forEach(({ get }) => {
    const key = norm(get(base.keyCol));
    const getters = { [base.id]: get };
    others.forEach(s => {
      const g = key ? lookups[s.id].get(key) : null;
      if (g) getters[s.id] = g; else missed[s.label] = (missed[s.label] || 0) + 1;
    });
    out.push(format.columns.map(c => (getters[c.sourceId] ? getters[c.sourceId](c.sourceCol) : '')));
  });
  Object.entries(missed).forEach(([label, n]) =>
    warnings.push(`${n} row(s) of "${base.label}" had no matching key in "${label}" (left blank).`));
  return { columns, rows: out, warnings };
}

function chunkRows(rows) {
  const chunks = [];
  let cur = [], size = 0;
  rows.forEach(r => {
    const len = JSON.stringify(r).length;
    if (cur.length && size + len > CHUNK_CHARS) { chunks.push(cur); cur = []; size = 0; }
    cur.push(r); size += len;
  });
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function loadReportRows(reportId) {
  const snap = await getDocs(query(collection(db, 'masterReports', reportId, 'chunks'), orderBy('i')));
  const rows = [];
  snap.docs.forEach(d => rows.push(...JSON.parse(d.data().data)));
  return rows;
}

function safeSheetName(name, used) {
  let base = String(name || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Sheet';
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 26)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}

function downloadWorkbook(sheets, filename) {
  const wb = XLSX.utils.book_new();
  const used = new Set();
  sheets.forEach(({ name, columns, rows }) => {
    const ws = XLSX.utils.aoa_to_sheet([columns, ...rows]);
    ws['!cols'] = columns.map((c, i) => ({
      wch: Math.min(40, Math.max(String(c).length, ...rows.slice(0, 200).map(r => String(r[i] ?? '').length)) + 2),
    }));
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(name, used));
  });
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  saveAs(new Blob([buf], { type: 'application/octet-stream' }), filename);
}

const fmtDate = (ts) => {
  const d = ts?.toDate ? ts.toDate() : null;
  return d ? d.toLocaleString() : '';
};

const sectionLabel = { fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--secondary)', marginBottom: '10px' };

function StatusLine({ status }) {
  if (!status?.text) return null;
  const color = status.kind === 'error' ? 'var(--error)' : status.kind === 'success' ? 'var(--success)' : 'var(--text-muted)';
  const Icon = status.kind === 'error' ? AlertCircle : status.kind === 'success' ? CheckCircle2 : Loader2;
  return (
    <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', color, fontSize: '13px', marginTop: '12px' }}>
      <Icon size={16} style={{ flexShrink: 0, marginTop: '2px' }} className={status.kind === 'busy' ? 'spin' : undefined} />
      <span style={{ whiteSpace: 'pre-line' }}>{status.text}</span>
    </div>
  );
}

// ───────────────────────────── Format editor ─────────────────────────────
function FormatEditor({ initial, onSaved, onCancel, userEmail }) {
  const [fmt, setFmt] = useState(initial);
  const [headers, setHeaders] = useState({}); // sourceId -> header list from a sample file
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);

  const setField = (k, v) => setFmt(f => ({ ...f, [k]: v }));
  const updateSource = (id, patch) => setFmt(f => ({ ...f, sources: f.sources.map(s => s.id === id ? { ...s, ...patch } : s) }));
  const addSource = () => setFmt(f => ({ ...f, sources: [...f.sources, { id: uid(), label: `Source ${f.sources.length + 1}`, keyCol: '' }] }));
  const removeSource = (id) => setFmt(f => ({
    ...f,
    sources: f.sources.filter(s => s.id !== id),
    columns: f.columns.filter(c => c.sourceId !== id),
  }));
  const addColumn = (sourceId) => setFmt(f => ({ ...f, columns: [...f.columns, { id: uid(), name: '', sourceId: sourceId || f.sources[0]?.id, sourceCol: '' }] }));
  const updateColumn = (id, patch) => setFmt(f => ({ ...f, columns: f.columns.map(c => c.id === id ? { ...c, ...patch } : c) }));
  const removeColumn = (id) => setFmt(f => ({ ...f, columns: f.columns.filter(c => c.id !== id) }));

  const loadSample = async (sourceId, file) => {
    if (!file) return;
    try {
      const h = await readHeaders(file);
      setHeaders(p => ({ ...p, [sourceId]: h }));
    } catch (e) {
      setStatus({ kind: 'error', text: `Could not read ${file.name}: ${e.message}` });
    }
  };

  // Adds every header of the sample file as an output column (skips ones already mapped).
  const addAllHeaders = (sourceId) => {
    const hs = headers[sourceId] || [];
    setFmt(f => {
      const have = new Set(f.columns.filter(c => c.sourceId === sourceId).map(c => norm(c.sourceCol)));
      const add = hs.filter(h => !have.has(norm(h))).map(h => ({ id: uid(), name: h, sourceId, sourceCol: h }));
      return { ...f, columns: [...f.columns, ...add] };
    });
  };

  const save = async () => {
    if (!fmt.name.trim()) return setStatus({ kind: 'error', text: 'Enter a format name.' });
    if (fmt.sources.some(s => !s.label.trim())) return setStatus({ kind: 'error', text: 'Every source needs a label.' });
    if (fmt.columns.length === 0) return setStatus({ kind: 'error', text: 'Add at least one output column.' });
    if (fmt.columns.some(c => !c.name.trim() || !c.sourceCol.trim())) return setStatus({ kind: 'error', text: 'Every column needs an output name and a source column.' });
    const names = fmt.columns.map(c => norm(c.name));
    if (new Set(names).size !== names.length) return setStatus({ kind: 'error', text: 'Output column names must be unique.' });
    if (fmt.mode === 'join' && fmt.sources.some(s => !s.keyCol.trim())) return setStatus({ kind: 'error', text: 'In "Join" mode every source needs a key column.' });

    setSaving(true);
    try {
      const { id, ...payload } = fmt;
      const data = {
        ...payload,
        name: fmt.name.trim(),
        columns: fmt.columns.map(c => ({ ...c, name: c.name.trim(), sourceCol: c.sourceCol.trim() })),
        updatedAt: serverTimestamp(),
      };
      if (id) await setDoc(doc(db, 'masterFormats', id), data, { merge: true });
      else await addDoc(collection(db, 'masterFormats'), { ...data, createdAt: serverTimestamp(), createdBy: userEmail || '' });
      onSaved();
    } catch (e) {
      setStatus({ kind: 'error', text: `Save failed: ${e.message}` });
      setSaving(false);
    }
  };

  const srcLabel = (id) => fmt.sources.find(s => s.id === id)?.label || '?';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div className="glass" style={{ padding: '20px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <div className="form-group"><label>Format name *</label>
          <input value={fmt.name} onChange={e => setField('name', e.target.value)} placeholder="e.g. Patient Master" /></div>
        <div className="form-group"><label>Description</label>
          <input value={fmt.description} onChange={e => setField('description', e.target.value)} placeholder="Optional" /></div>
        <div className="form-group" style={{ gridColumn: '1 / -1' }}><label>How are the sheets combined?</label>
          <select value={fmt.mode} onChange={e => setField('mode', e.target.value)}>
            <option value="join">Join by key — one row per row of the first sheet, other sheets are looked up by a key column</option>
            <option value="append">Append — rows of all sheets are stacked under each other</option>
          </select>
        </div>
      </div>

      <div className="glass" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <p style={{ ...sectionLabel, marginBottom: 0 }}>Excel sheets used by this format</p>
          <button className="btn-secondary" onClick={addSource} style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Sheet</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {fmt.sources.map((s, idx) => (
            <div key={s.id} style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.2fr 1.4fr auto', gap: '12px', alignItems: 'end', padding: '12px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px' }}>
              <div className="form-group"><label style={{ fontSize: '11px' }}>{idx === 0 && fmt.mode === 'join' ? 'Label (base sheet)' : 'Label'}</label>
                <input value={s.label} onChange={e => updateSource(s.id, { label: e.target.value })} /></div>
              <div className="form-group"><label style={{ fontSize: '11px' }}>Key column{fmt.mode === 'join' ? ' *' : ' (not used)'}</label>
                <ColInput value={s.keyCol} headers={headers[s.id]} onChange={v => updateSource(s.id, { keyCol: v })} disabled={fmt.mode !== 'join'} /></div>
              <div>
                <label style={{ fontSize: '11px', display: 'block', marginBottom: '6px', color: 'var(--text-muted)' }}>Sample file (loads column names)</label>
                <input type="file" accept=".xlsx,.xls,.csv" style={{ fontSize: '11px' }} onChange={e => loadSample(s.id, e.target.files?.[0])} />
                {headers[s.id] && <p style={{ fontSize: '10px', color: 'var(--success)', marginTop: '4px' }}>✓ {headers[s.id].length} columns detected</p>}
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                {headers[s.id] && <button className="btn-secondary" title="Add every column of the sample file" onClick={() => addAllHeaders(s.id)} style={{ padding: '6px 10px', fontSize: '11px' }}>Add all columns</button>}
                {fmt.sources.length > 1 && <button className="btn-secondary" title="Remove sheet" onClick={() => removeSource(s.id)} style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="glass" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <p style={{ ...sectionLabel, marginBottom: 0 }}>Output columns of the master {fmt.columns.length > 0 && `(${fmt.columns.length})`}</p>
          <button className="btn-secondary" onClick={() => addColumn()} style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Column</button>
        </div>
        {fmt.columns.length === 0 && <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>No columns yet. Add columns one by one, or load a sample file above and use “Add all columns”.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {fmt.columns.map(c => (
            <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1.3fr 32px', gap: '12px', alignItems: 'end' }}>
              <div className="form-group"><label style={{ fontSize: '11px' }}>Output column name</label>
                <input value={c.name} onChange={e => updateColumn(c.id, { name: e.target.value })} /></div>
              <div className="form-group"><label style={{ fontSize: '11px' }}>From sheet</label>
                <select value={c.sourceId} onChange={e => updateColumn(c.id, { sourceId: e.target.value })}>
                  {fmt.sources.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                  {!fmt.sources.some(s => s.id === c.sourceId) && <option value={c.sourceId}>{srcLabel(c.sourceId)}</option>}
                </select></div>
              <div className="form-group"><label style={{ fontSize: '11px' }}>Source column</label>
                <ColInput value={c.sourceCol} headers={headers[c.sourceId]} onChange={v => updateColumn(c.id, { sourceCol: v, name: c.name || v })} /></div>
              <button className="btn-secondary" title="Remove column" onClick={() => removeColumn(c.id)} style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </div>

      <StatusLine status={status} />
      <div style={{ display: 'flex', gap: '12px' }}>
        <button className="btn-primary" onClick={save} disabled={saving} style={{ gap: '8px' }}>
          {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />} Save Format
        </button>
        <button className="btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
      </div>
    </div>
  );
}

function ColInput({ value, headers, onChange, disabled }) {
  if (headers?.length) {
    return (
      <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled}>
        <option value="">— Select —</option>
        {value && !headers.includes(value) && <option value={value}>{value}</option>}
        {headers.map(h => <option key={h} value={h}>{h}</option>)}
      </select>
    );
  }
  return <input value={value} disabled={disabled} onChange={e => onChange(e.target.value)} placeholder="Column header" />;
}

// ───────────────────────────── Page ─────────────────────────────
export default function MasterData() {
  const { isAdmin, currentUser } = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState('home'); // home | formats | editFormat | generateTemplate | masterReport
  const [formats, setFormats] = useState([]);
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);

  // generate-template-report state
  const [genFormatId, setGenFormatId] = useState('');
  const [genName, setGenName] = useState('');
  const [files, setFiles] = useState({}); // sourceId -> File[]
  const [genStatus, setGenStatus] = useState(null);
  const [busy, setBusy] = useState(false);

  // daily patient master state
  const [dpTemplates, setDpTemplates] = useState([]);
  const [dpTemplateId, setDpTemplateId] = useState('');
  const [dpFiles, setDpFiles] = useState([]);
  const [dpRows, setDpRows] = useState([]);
  const [dpDate, setDpDate] = useState('');
  const [dpStatus, setDpStatus] = useState(null);

  // master report state
  const [picked, setPicked] = useState([]);
  const [combineMode, setCombineMode] = useState('one'); // one | sheets
  const [mrStatus, setMrStatus] = useState(null);

  const reload = useCallback(async () => {
    try {
      const [f, r, t] = await Promise.all([
        getDocs(query(collection(db, 'masterFormats'))),
        getDocs(query(collection(db, 'masterReports'))),
        getDocs(query(collection(db, 'templates'))),
      ]);
      setDpTemplates(t.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => x.type === 'daily_patient_master'));
      setFormats(f.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)));
      setReports(r.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)));
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const genFormat = formats.find(f => f.id === genFormatId);

  const deleteFormat = async (f) => {
    if (!window.confirm(`Delete format "${f.name}"? Reports already generated from it are kept.`)) return;
    await deleteDoc(doc(db, 'masterFormats', f.id));
    reload();
  };

  const generateTemplateReport = async () => {
    if (!genFormat) return;
    const missing = genFormat.sources.filter(s => !(files[s.id] || []).length);
    if (missing.length) return setGenStatus({ kind: 'error', text: `Upload a file for: ${missing.map(s => s.label).join(', ')}` });
    setBusy(true);
    setGenStatus({ kind: 'busy', text: 'Starting…' });
    try {
      const { columns, rows, warnings } = await buildMasterRows(genFormat, files, t => setGenStatus({ kind: 'busy', text: t }));
      if (rows.length === 0) throw new Error('No rows were produced. Check that the uploaded files contain data and match the format.');
      setGenStatus({ kind: 'busy', text: `Saving ${rows.length} rows…` });
      const chunks = chunkRows(rows);
      const name = genName.trim() || `${genFormat.name} – ${new Date().toLocaleDateString()}`;
      const ref = await addDoc(collection(db, 'masterReports'), {
        name, formatId: genFormat.id, formatName: genFormat.name, columns,
        rowCount: rows.length, chunkCount: chunks.length,
        sourceFiles: Object.values(files).flat().map(f => f.name),
        createdAt: serverTimestamp(), createdBy: currentUser?.email || '',
      });
      for (let i = 0; i < chunks.length; i++) {
        await setDoc(doc(db, 'masterReports', ref.id, 'chunks', String(i).padStart(5, '0')), { i, data: JSON.stringify(chunks[i]) });
      }
      downloadWorkbook([{ name, columns, rows }], `${name.replace(/[\\/:*?"<>|]/g, '_')}.xlsx`);
      setGenStatus({ kind: 'success', text: `Saved “${name}” (${rows.length} rows, ${columns.length} columns) and downloaded it.${warnings.length ? '\n' + warnings.join('\n') : ''}` });
      setFiles({}); setGenName('');
      await reload();
    } catch (e) {
      console.error(e);
      setGenStatus({ kind: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const downloadReport = async (r) => {
    try {
      const rows = await loadReportRows(r.id);
      downloadWorkbook([{ name: r.name, columns: r.columns, rows }], `${r.name.replace(/[\\/:*?"<>|]/g, '_')}.xlsx`);
    } catch (e) { alert(`Download failed: ${e.message}`); }
  };

  const deleteReport = async (r) => {
    if (!window.confirm(`Delete saved master template report "${r.name}"?`)) return;
    try {
      const snap = await getDocs(collection(db, 'masterReports', r.id, 'chunks'));
      await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
      await deleteDoc(doc(db, 'masterReports', r.id));
      setPicked(p => p.filter(id => id !== r.id));
      reload();
    } catch (e) { alert(`Delete failed: ${e.message}`); }
  };

  const generateMasterReport = async () => {
    const sel = reports.filter(r => picked.includes(r.id));
    if (sel.length === 0) return setMrStatus({ kind: 'error', text: 'Select at least one saved master template report.' });
    setBusy(true);
    setMrStatus({ kind: 'busy', text: 'Loading saved reports…' });
    try {
      const loaded = [];
      for (const r of sel) {
        setMrStatus({ kind: 'busy', text: `Loading ${r.name}…` });
        loaded.push({ r, rows: await loadReportRows(r.id) });
      }
      let sheets;
      if (combineMode === 'sheets') {
        sheets = loaded.map(({ r, rows }) => ({ name: r.name, columns: r.columns, rows }));
      } else {
        const union = [];
        const seen = new Map(); // normalized name -> index
        loaded.forEach(({ r }) => r.columns.forEach(c => { if (!seen.has(norm(c))) { seen.set(norm(c), union.length); union.push(c); } }));
        const all = [];
        loaded.forEach(({ r, rows }) => {
          const idx = r.columns.map(c => seen.get(norm(c)));
          rows.forEach(row => {
            const out = new Array(union.length + 1).fill('');
            out[0] = r.name;
            idx.forEach((u, i) => { out[u + 1] = row[i]; });
            all.push(out);
          });
        });
        sheets = [{ name: 'Master Report', columns: ['Master Template Report', ...union], rows: all }];
      }
      downloadWorkbook(sheets, `Master Report ${new Date().toISOString().slice(0, 10)}.xlsx`);
      setMrStatus({ kind: 'success', text: `Generated master report from ${sel.length} saved report(s) and downloaded it.` });
    } catch (e) {
      console.error(e);
      setMrStatus({ kind: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const dpTemplate = dpTemplates.find(t => t.id === dpTemplateId);
  const dpOptions = dpTemplate && dpRows.length ? getDailyPatientOptions(dpRows, dpTemplate) : { dates: [], patientCount: 0 };

  const setDpFileList = async (list) => {
    setDpFiles(list); setDpDate(''); setDpStatus(null);
    try {
      const all = [];
      for (const f of list) all.push(...await readFileRows(f));
      setDpRows(all);
    } catch (e) { setDpRows([]); setDpStatus({ kind: 'error', text: `Could not read file: ${e.message}` }); }
  };

  const generateDailyPatient = async () => {
    if (!dpTemplate) return setDpStatus({ kind: 'error', text: 'Select a Daily Patient Master template.' });
    if (!dpFiles.length) return setDpStatus({ kind: 'error', text: 'Upload at least one file.' });
    setBusy(true); setDpStatus({ kind: 'busy', text: 'Generating…' });
    try {
      const { buffer, report } = await buildDailyPatientMasterWorkbook(dpRows, dpTemplate, dpDate);
      if (!report.days.length) throw new Error('No appointments found. Check the column mapping and filters in the template.');
      const safe = String(dpTemplate.name || 'DailyPatientMaster').replace(/[^a-zA-Z0-9]/g, '_');
      saveAs(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${safe}_${dpDate || new Date().toISOString().slice(0, 10)}.xlsx`);
      setDpStatus({ kind: 'success', text: `Generated ${report.days.length} day sheet(s) with ${report.patients} patient row(s).` });
    } catch (e) {
      console.error(e);
      setDpStatus({ kind: 'error', text: e.message });
    } finally { setBusy(false); }
  };

  const goHome = () => { setView('home'); setEditing(null); setGenStatus(null); setMrStatus(null); };

  const titles = {
    home: ['Master Data', 'Combine several Excel sheets into master datasets, save them, and merge saved masters into one report.'],
    formats: ['Master Formats', 'Templates that describe how multiple Excel sheets are combined into one master dataset.'],
    editFormat: [editing?.id ? 'Edit Master Format' : 'Create Master Format', 'Pick the sheets, key columns and the output columns of the master.'],
    generateTemplate: ['Generate Master Template Report', 'Upload the Excel sheets for a format and generate a master dataset from it.'],
    dailyPatient: ['Daily Patient Master', 'Patients in rows, hourly time slots in columns, plotted as Doctor code - Treatment letter and shaded by defined treatment time.'],
    masterReport: ['Generate Master Report', 'Combine several saved master template reports into one Excel file.'],
  };

  if (loading) return <div style={{ padding: '40px' }}><Loader2 className="spin" /></div>;

  return (
    <div>
      <div className="page-header" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        {view !== 'home' && (
          <button className="btn-secondary" onClick={view === 'editFormat' ? () => setView('formats') : goHome} style={{ padding: '8px' }} title="Back"><ArrowLeft size={18} /></button>
        )}
        <div>
          <h1 className="page-title">{titles[view][0]}</h1>
          <p className="page-description">{titles[view][1]}</p>
        </div>
      </div>

      {/* ───────── HOME ───────── */}
      {view === 'home' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            {isAdmin && (
              <button className="btn-primary" onClick={() => setView('formats')} style={{ gap: '8px', width: 'auto' }}>
                <Layers size={18} /> Create Master Formats
              </button>
            )}
            <button className="btn-primary" onClick={() => { setGenStatus(null); setView('generateTemplate'); }} style={{ gap: '8px', width: 'auto' }}>
              <FilePlus2 size={18} /> Generate Master Template Reports
            </button>
            <button className="btn-primary" onClick={() => { setDpStatus(null); setView('dailyPatient'); }} style={{ gap: '8px', width: 'auto' }}>
              <ClipboardList size={18} /> Daily Patient Master
            </button>
            {reports.length > 0 && (
              <button className="btn-primary" onClick={() => { setMrStatus(null); setView('masterReport'); }} style={{ gap: '8px', width: 'auto' }}>
                <Files size={18} /> Generate Master Report
              </button>
            )}
          </div>

          <div className="glass" style={{ padding: '20px' }}>
            <p style={sectionLabel}>Saved master template reports ({reports.length})</p>
            {reports.length === 0 ? (
              <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                Nothing saved yet. {formats.length === 0 ? (isAdmin ? 'Start by creating a master format.' : 'Ask an administrator to create a master format first.') : 'Use “Generate Master Template Reports” to create the first one.'}
              </p>
            ) : (
              <ReportTable reports={reports} onDownload={downloadReport} onDelete={deleteReport}
                canDelete={(r) => isAdmin || r.createdBy === currentUser?.email} />
            )}
          </div>
        </div>
      )}

      {/* ───────── FORMAT LIST ───────── */}
      {view === 'formats' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div>
            <button className="btn-primary" style={{ gap: '8px', width: 'auto' }} onClick={() => { setEditing(newFormat()); setView('editFormat'); }}>
              <Plus size={18} /> New Master Format
            </button>
          </div>
          <div className="glass" style={{ padding: '20px' }}>
            <p style={sectionLabel}>Master formats ({formats.length})</p>
            {formats.length === 0 && <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>No formats yet.</p>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {formats.map(f => (
                <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 14px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px' }}>
                  <Database size={18} style={{ color: 'var(--secondary)' }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{f.name}</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                      {f.mode === 'join' ? 'Join by key' : 'Append'} · {f.sources.length} sheet(s) · {f.columns.length} columns{f.description ? ` · ${f.description}` : ''}
                    </div>
                  </div>
                  <button className="btn-secondary" title="Edit" onClick={() => { setEditing(f); setView('editFormat'); }} style={{ padding: '6px 10px' }}><Pencil size={14} /></button>
                  <button className="btn-secondary" title="Delete" onClick={() => deleteFormat(f)} style={{ padding: '6px 10px', color: 'var(--error)' }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {view === 'editFormat' && editing && (
        <FormatEditor initial={editing} userEmail={currentUser?.email}
          onSaved={async () => { await reload(); setEditing(null); setView('formats'); }}
          onCancel={() => setView('formats')} />
      )}

      {/* ───────── GENERATE TEMPLATE REPORT ───────── */}
      {view === 'generateTemplate' && (
        <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '820px' }}>
          {formats.length === 0 ? (
            <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>There are no master formats yet. {isAdmin ? 'Create one first.' : 'Ask an administrator to create one.'}</p>
          ) : (
            <>
              <div className="form-group"><label>Master format</label>
                <select value={genFormatId} onChange={e => { setGenFormatId(e.target.value); setFiles({}); setGenStatus(null); }}>
                  <option value="">— Select a format —</option>
                  {formats.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select></div>

              {genFormat && (
                <>
                  <div className="form-group"><label>Name for this report (optional)</label>
                    <input value={genName} onChange={e => setGenName(e.target.value)} placeholder={`${genFormat.name} – ${new Date().toLocaleDateString()}`} /></div>
                  <p style={sectionLabel}>Upload the sheets</p>
                  {genFormat.sources.map(s => (
                    <SourceUpload key={s.id} source={s} files={files[s.id] || []}
                      onChange={fs => setFiles(p => ({ ...p, [s.id]: fs }))} />
                  ))}
                  <div>
                    <button className="btn-primary" disabled={busy} onClick={generateTemplateReport} style={{ gap: '8px', width: 'auto' }}>
                      {busy ? <Loader2 size={16} className="spin" /> : <FilePlus2 size={16} />} Generate
                    </button>
                  </div>
                </>
              )}
              <StatusLine status={genStatus} />
            </>
          )}
        </div>
      )}

      {/* ───────── DAILY PATIENT MASTER ───────── */}
      {view === 'dailyPatient' && (
        <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '820px' }}>
          {dpTemplates.length === 0 ? (
            <>
              <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>No Daily Patient Master template exists yet. {isAdmin ? 'Create one to choose the columns and the treatment timings.' : 'Ask an administrator to create one.'}</p>
              {isAdmin && <div><button className="btn-primary" style={{ width: 'auto', gap: '8px' }} onClick={() => navigate('/daily-patient-master-designer')}><Plus size={16} /> Create Daily Patient Master</button></div>}
            </>
          ) : (
            <>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'end' }}>
                <div className="form-group" style={{ flex: 1 }}><label>Daily Patient Master template</label>
                  <select value={dpTemplateId} onChange={e => { setDpTemplateId(e.target.value); setDpDate(''); setDpStatus(null); }}>
                    <option value="">— Select a template —</option>
                    {dpTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select></div>
                {isAdmin && (
                  <>
                    {dpTemplateId && <button className="btn-secondary" onClick={() => navigate(`/daily-patient-master-designer?id=${dpTemplateId}`)} style={{ gap: '6px' }}><Pencil size={14} /> Edit</button>}
                    <button className="btn-secondary" onClick={() => navigate('/daily-patient-master-designer')} style={{ gap: '6px' }}><Plus size={14} /> New</button>
                  </>
                )}
              </div>
              {dpTemplate && (
                <>
                  <SourceUpload source={{ label: 'Patient appointment sheet(s)' }} files={dpFiles} onChange={setDpFileList} />
                  <div className="form-group"><label>Date</label>
                    <select value={dpDate} onChange={e => setDpDate(e.target.value)} disabled={!dpOptions.dates.length}>
                      <option value="">{dpFiles.length ? 'All dates (one sheet per day)' : 'Upload a file to choose a date'}</option>
                      {dpOptions.dates.map(d => <option key={d} value={d}>{d.slice(8, 10)}/{d.slice(5, 7)}/{d.slice(0, 4)}</option>)}
                    </select>
                    {dpFiles.length > 0 && <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>{dpOptions.dates.length} day(s), {dpOptions.patientCount} patient(s) found</p>}
                  </div>
                  <div>
                    <button className="btn-primary" disabled={busy || !dpFiles.length} onClick={generateDailyPatient} style={{ gap: '8px', width: 'auto' }}>
                      {busy ? <Loader2 size={16} className="spin" /> : <Download size={16} />} Generate
                    </button>
                  </div>
                </>
              )}
              <StatusLine status={dpStatus} />
            </>
          )}
        </div>
      )}

      {/* ───────── MASTER REPORT ───────── */}
      {view === 'masterReport' && (
        <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '900px' }}>
          <p style={sectionLabel}>Select saved master template reports</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {reports.map(r => (
              <label key={r.id} style={{ display: 'flex', gap: '12px', alignItems: 'center', padding: '10px 12px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '10px', cursor: 'pointer' }}>
                <input type="checkbox" checked={picked.includes(r.id)} onChange={() => setPicked(p => p.includes(r.id) ? p.filter(x => x !== r.id) : [...p, r.id])} />
                <FileSpreadsheet size={16} style={{ color: 'var(--secondary)' }} />
                <span style={{ flex: 1 }}>{r.name}</span>
                <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{r.formatName} · {r.rowCount} rows</span>
              </label>
            ))}
          </div>
          <div className="form-group"><label>Output layout</label>
            <select value={combineMode} onChange={e => setCombineMode(e.target.value)}>
              <option value="one">One sheet — rows stacked, columns merged by name (adds a “Master Template Report” column)</option>
              <option value="sheets">One sheet per selected report</option>
            </select></div>
          <div>
            <button className="btn-primary" disabled={busy || picked.length === 0} onClick={generateMasterReport} style={{ gap: '8px', width: 'auto' }}>
              {busy ? <Loader2 size={16} className="spin" /> : <Download size={16} />} Generate Master Report
            </button>
          </div>
          <StatusLine status={mrStatus} />
        </div>
      )}
    </div>
  );
}

function ReportTable({ reports, onDownload, onDelete, canDelete }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
            <th style={{ padding: '8px' }}>Name</th><th style={{ padding: '8px' }}>Format</th>
            <th style={{ padding: '8px' }}>Rows</th><th style={{ padding: '8px' }}>Created</th><th />
          </tr>
        </thead>
        <tbody>
          {reports.map(r => (
            <tr key={r.id} style={{ borderTop: '1px solid var(--border)' }}>
              <td style={{ padding: '10px 8px', fontWeight: 600 }}>{r.name}</td>
              <td style={{ padding: '10px 8px' }}>{r.formatName}</td>
              <td style={{ padding: '10px 8px' }}>{r.rowCount}</td>
              <td style={{ padding: '10px 8px', color: 'var(--text-muted)' }}>{fmtDate(r.createdAt)}{r.createdBy ? ` · ${r.createdBy}` : ''}</td>
              <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                <button className="btn-secondary" title="Download" onClick={() => onDownload(r)} style={{ padding: '6px 10px', marginRight: '6px' }}><Download size={14} /></button>
                {canDelete(r) && <button className="btn-secondary" title="Delete" onClick={() => onDelete(r)} style={{ padding: '6px 10px', color: 'var(--error)' }}><Trash2 size={14} /></button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SourceUpload({ source, files, onChange }) {
  const ref = useRef(null);
  const add = (e) => {
    const incoming = Array.from(e.target.files || []).filter(f => /\.(xlsx|xls|csv)$/i.test(f.name));
    const seen = new Set(files.map(f => `${f.name}_${f.size}`));
    onChange([...files, ...incoming.filter(f => !seen.has(`${f.name}_${f.size}`))]);
    e.target.value = '';
  };
  return (
    <div style={{ padding: '12px 14px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <strong style={{ flex: 1 }}>{source.label}</strong>
        <button className="btn-secondary" onClick={() => ref.current?.click()} style={{ padding: '6px 12px', fontSize: '12px', gap: '6px' }}><Upload size={13} /> Choose file(s)</button>
        <input ref={ref} type="file" multiple accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={add} />
      </div>
      {files.map((f, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', marginTop: '8px', color: 'var(--text-muted)' }}>
          <FileSpreadsheet size={14} /> <span style={{ flex: 1 }}>{f.name}</span>
          <button onClick={() => onChange(files.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--error)' }}><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}
