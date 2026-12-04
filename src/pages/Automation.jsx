import React, { useEffect, useState } from 'react';
import { db } from '../firebase/config';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { Save, Loader2, CheckCircle2, AlertCircle, Send, Plus, Trash2 } from 'lucide-react';
import { DEFAULT_AUTOMATION, reportTypeLabel, parseNames, fileSlots, parseRecipients, branchNameError, recipientsFor, reportUsesBranch, isCombined } from '../utils/automationShared';
import AddReportsPanel from '../components/AddReportsPanel';

const STATE_COLORS = { sent: 'var(--success)', saved: 'var(--success)', error: 'var(--error)', failed: 'var(--error)' };
const hint = { fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' };
const toText = (numbers) => (numbers || []).map(n => `+${n}`).join('\n');
const explain = (err) => (err.code === 'permission-denied'
  ? 'Permission denied. Publish the updated Firestore rules (see automation/README.md).'
  : err.message);

export default function Automation() {
  const [templates, setTemplates] = useState([]);
  const [form, setForm] = useState({ ...DEFAULT_AUTOMATION, branches: [] });
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }
  const [loadFailed, setLoadFailed] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const [tplSnap, cfgSnap, statusSnap] = await Promise.all([
          getDocs(collection(db, 'templates')),
          getDoc(doc(db, 'automation', 'config')),
          getDoc(doc(db, 'automation', 'status')),
        ]);
        setTemplates(tplSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name))));
        const cfg = { ...DEFAULT_AUTOMATION, ...(cfgSnap.data() || {}) };
        // recipients are edited as text and stored as a list of numbers
        cfg.reports = Object.fromEntries(Object.entries(cfg.reports || {}).map(([id, r]) => [id, { ...r, recipientsText: toText(r.recipients), doctorsText: (r.doctors || []).join('\n') }]));
        cfg.branches = (cfg.branches || []).map(b => ({ ...b, recipientsText: toText(b.recipients) }));
        setForm(cfg);
        setStatus(statusSnap.data() || null);
      } catch (err) {
        console.error(err);
        setLoadFailed(true); // saving now could overwrite settings that were not read
        setMessage({ ok: false, text: explain(err) });
      } finally { setLoading(false); }
    })();
  }, []);

  const setField = (k, v) => { setMessage(null); setForm(p => ({ ...p, [k]: v })); };
  const setReport = (id, u) => { setMessage(null); setForm(p => ({ ...p, reports: { ...p.reports, [id]: { ...(p.reports[id] || {}), ...u } } })); };

  const setBranch = (id, u) => { setMessage(null); setForm(p => ({ ...p, branches: p.branches.map(b => (b.id === id ? { ...b, ...u } : b)) })); };
  const addBranch = () => setField('branches', [...form.branches, { id: `br_${Date.now()}`, name: '', recipientsText: '' }]);
  const removeBranch = (id) => setField('branches', form.branches.filter(b => b.id !== id));
  const setAllReports = (enabled) => added.forEach(t => setReport(t.id, { enabled }));
  const addReports = (ids, recipientsText) => {
    ids.forEach(id => setReport(id, { enabled: true, recipientsText, fileMatches: [], excludedBranches: [] }));
    setAdding(false);
    setMessage({ ok: true, text: `${ids.length} report(s) added. Check their settings, then click Save Settings.` });
  };
  const removeReport = (id) => {
    setMessage({ ok: true, text: 'Report removed. Click Save Settings to apply.' });
    setForm(p => ({ ...p, reports: Object.fromEntries(Object.entries(p.reports).filter(([key]) => key !== id)) }));
  };
  const toggleReportBranch = (reportId, branchId, on) => {
    const excluded = form.reports[reportId]?.excludedBranches || [];
    setReport(reportId, { excludedBranches: on ? excluded.filter(x => x !== branchId) : [...excluded, branchId] });
  };

  // the reports the admin has added to automation (a deleted template drops out on the next save)
  const added = templates.filter(t => form.reports[t.id]);

  const handleSave = async () => {
    const fail = (text) => setMessage({ ok: false, text });
    if (!form.runTime) return fail('Choose the daily send time.');
    if (!form.whatsappTemplate.trim() || !form.whatsappLanguage.trim()) return fail('Enter the WhatsApp template name and language.');
    const branches = [];
    for (const b of form.branches) {
      const problem = branchNameError(b.name, branches.map(x => x.name));
      if (problem) return fail(problem);
      const { valid, invalid } = parseRecipients(b.recipientsText);
      if (invalid.length) return fail(`${b.name}: invalid number(s): ${invalid.join(', ')}`);
      branches.push({ id: b.id, name: b.name.trim(), recipients: valid });
    }
    const reports = {};
    for (const t of added) {
      const r = form.reports[t.id];
      const { valid, invalid } = parseRecipients(r.recipientsText);
      if (r.enabled && invalid.length) return fail(`${t.name}: invalid number(s): ${invalid.join(', ')}`);
      const slots = fileSlots(t);
      const fileMatches = slots.map((_, i) => String(r.fileMatches?.[i] || '').trim());
      const filtersNeeded = slots.filter((slot, i) => !slot.optional || fileMatches[i]).length > 1;
      if (r.enabled && filtersNeeded && slots.some((slot, i) => !slot.optional && !fileMatches[i])) return fail(`${t.name}: enter a file name filter for each file it reads.`);
      const excludedBranches = (r.excludedBranches || []).filter(id => branches.some(b => b.id === id));
      const report = { enabled: !!r.enabled, recipients: valid, fileMatches, excludedBranches };
      if (t.type === 'scoreboard') report.combineBranches = !!r.combineBranches;
      if (report.enabled) {
        const used = branches.filter(b => reportUsesBranch(report, b));
        if (branches.length && !used.length) return fail(`${t.name}: select at least one branch, or turn the report off.`);
        const combined = isCombined(t, report, branches);
        if (combined && !valid.length) return fail(`${t.name}: the combined report goes only to "Numbers for the combined report". Add at least one.`);
        const silent = combined ? [] : (branches.length ? used : [null]).filter(b => !recipientsFor(report, b).length);
        if (silent.length) return fail(`${t.name}: no WhatsApp number${branches.length ? ` for ${silent.map(b => b.name).join(', ')}` : ''}. Add numbers to the report or to the branch.`);
      }
      if (t.type === 'consultation_schedule') report.doctors = parseNames(r.doctorsText);
      reports[t.id] = report;
    }
    setSaving(true);
    try {
      await setDoc(doc(db, 'automation', 'config'), {
        runTime: form.runTime, whatsappTemplate: form.whatsappTemplate.trim(), whatsappLanguage: form.whatsappLanguage.trim(),
        branches, reports, updatedAt: new Date().toISOString(),
      });
      setMessage({ ok: true, text: 'Saved. The office PC uses these settings on its next run.' });
    } catch (err) { console.error(err); fail(explain(err)); }
    finally { setSaving(false); }
  };

  if (loading) return <div className="loading-screen"><Loader2 className="spinner" size={32} /> Loading Automation...</div>;

  const stale = status?.checkedAt && Date.now() - new Date(status.checkedAt).getTime() > 45 * 60 * 1000;
  const automated = added.filter(t => form.reports[t.id].enabled);
  const available = templates.filter(t => !form.reports[t.id]);
  // one WhatsApp message per report, per branch, per number
  const dailyMessages = automated.reduce((total, t) => {
    const r = form.reports[t.id];
    const shared = parseRecipients(r.recipientsText).valid;
    if (isCombined(t, r, form.branches)) return total + (form.branches.some(b => reportUsesBranch(r, b)) ? shared.length : 0);
    const targets = form.branches.length ? form.branches.filter(b => reportUsesBranch(r, b)) : [null];
    return total + targets.reduce((n, b) => n + recipientsFor({ recipients: shared }, { recipients: parseRecipients(b?.recipientsText).valid }).length, 0);
  }, 0);

  return (
    <div style={{ padding: '0 20px', color: 'var(--text-main)' }}>
      <header className="page-header" style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}><Send size={30} color="var(--primary)" /> Report Automation</h1>
            <p className="page-description">Each day the office PC creates a dated folder with one sub-folder per branch in Google Drive, reads the master Excel uploaded to each branch folder, generates the automated reports and sends them on WhatsApp.</p>
          </div>
          <button onClick={handleSave} disabled={saving || loadFailed} className="btn-primary" style={{ padding: '12px 24px', gap: '8px', minWidth: '170px' }}>
            {saving ? <Loader2 className="spinner" size={18} /> : <Save size={18} />} Save Settings
          </button>
        </div>
      </header>

      {message && (
        <div className="glass" style={{ padding: '12px 16px', marginBottom: '16px', display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', color: message.ok ? 'var(--success)' : 'var(--error)' }}>
          {message.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />} {message.text}
        </div>
      )}

      <div className="glass" style={{ padding: '20px', marginBottom: '24px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
        <div className="form-group"><label>Daily send time (office PC time)</label>
          <input type="time" value={form.runTime} onChange={e => setField('runTime', e.target.value)} />
          <p style={hint}>If the file is uploaded later, the report is sent soon after it arrives.</p></div>
        <div className="form-group"><label>WhatsApp template name</label>
          <input value={form.whatsappTemplate} onChange={e => setField('whatsappTemplate', e.target.value)} />
          <p style={hint}>Approved template with a document header and two body variables (report, date).</p></div>
        <div className="form-group"><label>Template language code</label>
          <input value={form.whatsappLanguage} onChange={e => setField('whatsappLanguage', e.target.value)} />
          <p style={hint}>Exactly as approved, e.g. en or en_US.</p></div>
      </div>

      <div className="glass" style={{ padding: '20px', marginBottom: '24px' }}>
        <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', marginBottom: '10px' }}>Last run</p>
        {!status ? <p style={hint}>The office PC job has not reported yet.</p> : (
          <div style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div>Last check: {status.checkedAt ? new Date(status.checkedAt).toLocaleString('en-IN') : '-'}{stale && <span style={{ color: 'var(--error)' }}> — no check for over 45 minutes. Confirm the office PC is on.</span>}</div>
            {status.error && <div style={{ color: 'var(--error)' }}>{status.error}</div>}
            {Object.entries(status.reports || {}).map(([id, r]) => (
              <div key={id}><strong>{r.name}</strong> ({status.date}): <span style={{ color: STATE_COLORS[r.state] || 'var(--text-muted)' }}>{r.state}</span> — {r.message}</div>
            ))}
          </div>
        )}
      </div>

      <div className="glass" style={{ padding: '20px', marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
          <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase' }}>Branches ({form.branches.length})</p>
          <button onClick={addBranch} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Branch</button>
        </div>
        <p style={{ ...hint, marginBottom: '14px' }}>A folder with each branch name is created inside every dated folder. A branch's numbers receive every automated report of that branch only.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '14px' }}>
          {form.branches.map(b => (
            <div key={b.id} style={{ padding: '12px', border: '1px solid var(--border)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div className="form-group" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <input value={b.name} placeholder="Branch name" aria-label="Branch name" onChange={e => setBranch(b.id, { name: e.target.value })} />
                <button onClick={() => removeBranch(b.id)} className="btn-secondary" title="Remove branch" style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>
              </div>
              <div className="form-group">
                <label style={{ fontSize: '11px' }}>Branch WhatsApp numbers ({parseRecipients(b.recipientsText).valid.length})</label>
                <textarea rows={3} value={b.recipientsText || ''} onChange={e => setBranch(b.id, { recipientsText: e.target.value })} placeholder="One per line" />
              </div>
            </div>
          ))}
        </div>
        {!form.branches.length && !loadFailed && <p style={hint}>No branches: files are read directly from the dated folder.</p>}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '10px', flexWrap: 'wrap' }}>
        <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase' }}>Automated reports ({automated.length} on of {added.length} added · up to {dailyMessages} WhatsApp message(s) a day)</p>
        <div style={{ display: 'flex', gap: '8px' }}>
          {added.length > 1 && (
            <>
              <button onClick={() => setAllReports(true)} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px' }}>All On</button>
              <button onClick={() => setAllReports(false)} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px' }}>All Off</button>
            </>
          )}
          <button onClick={() => setAdding(v => !v)} disabled={loadFailed} className="btn-primary" style={{ padding: '6px 14px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Reports</button>
        </div>
      </div>
      {adding && <AddReportsPanel templates={available} onAdd={addReports} onClose={() => setAdding(false)} />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {!added.length && !loadFailed && <p style={hint}>No reports added yet. Click Add Reports to choose them.</p>}
        {added.map(t => {
          const r = form.reports[t.id];
          const slots = fileSlots(t);
          const count = parseRecipients(r.recipientsText).valid.length;
          return (
            <div key={t.id} className="glass" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <label style={{ display: 'flex', gap: '10px', alignItems: 'center', fontWeight: '700', cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={!!r.enabled} onChange={e => setReport(t.id, { enabled: e.target.checked })} />
                {t.name}
                <span style={{ ...hint, marginTop: 0 }}>{reportTypeLabel(t)} · {r.enabled ? 'On' : 'Off'}</span>
              </label>
                <button onClick={() => removeReport(t.id)} className="btn-secondary" title="Remove from automation" style={{ padding: '6px 10px', fontSize: '11px', gap: '6px', color: 'var(--error)' }}><Trash2 size={14} /> Remove</button>
              </div>
              {r.enabled && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '14px' }}>
                  {form.branches.length > 0 && (
                    <div style={{ gridColumn: '1 / -1', display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px' }}>
                      <span style={{ fontWeight: '700' }}>Branches:</span>
                      {form.branches.map(b => (
                        <label key={b.id} style={{ display: 'flex', gap: '6px', alignItems: 'center', cursor: 'pointer' }}>
                          <input type="checkbox" style={{ width: 'auto' }} checked={reportUsesBranch(r, b)} onChange={e => toggleReportBranch(t.id, b.id, e.target.checked)} />
                          {b.name || '(unnamed)'}
                        </label>
                      ))}
                    </div>
                  )}
                  {t.type === 'scoreboard' && form.branches.length > 0 && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>
                        <input type="checkbox" style={{ width: 'auto' }} checked={!!r.combineBranches} onChange={e => setReport(t.id, { combineBranches: e.target.checked })} />
                        Combine the selected branches into one report
                      </label>
                      <p style={hint}>One file with the branches one below the other, sent once every selected branch folder has its Excel. Branch WhatsApp numbers do not receive it.</p>
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {slots.map((slot, i) => (
                      <div className="form-group" key={i}>
                        <label>{slot.label}</label>
                        <input value={r.fileMatches?.[i] || ''} placeholder={slot.optional ? 'e.g. leave' : 'e.g. appointments'} onChange={e => setReport(t.id, { fileMatches: slots.map((_, j) => (j === i ? e.target.value : r.fileMatches?.[j] || '')) })} />
                      </div>
                    ))}
                    <p style={hint}>Required when a branch folder holds more than one Excel file. Applies to every branch.</p>
                    {t.type === 'consultation_schedule' && (
                      <div className="form-group">
                        <label>Only these doctors (optional)</label>
                        <textarea rows={3} value={r.doctorsText || ''} onChange={e => setReport(t.id, { doctorsText: e.target.value })} placeholder="One name per line, as written in the Excel" />
                        <p style={hint}>Blank = every doctor in the branch file. One sheet per doctor, for the latest month in the file.</p>
                      </div>
                    )}
                  </div>
                  <div className="form-group">
                    <label>{isCombined(t, r, form.branches) ? 'Numbers for the combined report' : 'Numbers for all selected branches'} ({count})</label>
                    <textarea rows={5} value={r.recipientsText || ''} onChange={e => setReport(t.id, { recipientsText: e.target.value })} placeholder={'One per line\n98765 43210\n+971 50 123 4567'} />
                    <p style={hint}>For people who need every branch, e.g. management. 10-digit numbers are treated as Indian (+91); use + and the country code for others.</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
