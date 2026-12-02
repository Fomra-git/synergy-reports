import React, { useState } from 'react';
import { reportTypeLabel, parseRecipients } from '../utils/automationShared';

const hint = { fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' };
const row = { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px' };

// Picker on the Automation page: choose several report templates and add them to automation in one go.
// "templates" are the ones not added yet; onAdd(ids, recipientsText).
export default function AddReportsPanel({ templates, onAdd, onClose }) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState([]);
  const [numbers, setNumbers] = useState('');

  const query = search.trim().toLowerCase();
  const shown = templates.filter(t => `${t.name} ${reportTypeLabel(t)}`.toLowerCase().includes(query));
  const allShownPicked = shown.length > 0 && shown.every(t => picked.includes(t.id));
  const { invalid } = parseRecipients(numbers);

  const toggle = (id) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  const toggleAll = () => setPicked(p => (allShownPicked
    ? p.filter(id => !shown.some(t => t.id === id))
    : [...new Set([...p, ...shown.map(t => t.id)])]));

  return (
    <div className="glass" style={{ padding: '20px', marginBottom: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div className="form-group">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search reports..." aria-label="Search reports" autoFocus />
      </div>

      {shown.length > 0 ? (
        <>
          <label style={{ ...row, fontWeight: '700', cursor: 'pointer' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={allShownPicked} onChange={toggleAll} /> Select all ({shown.length})
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '8px', maxHeight: '260px', overflowY: 'auto' }}>
            {shown.map(t => (
              <label key={t.id} style={{ ...row, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: '10px', cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={picked.includes(t.id)} onChange={() => toggle(t.id)} />
                <span>{t.name}<span style={{ ...hint, display: 'block', marginTop: 0 }}>{reportTypeLabel(t)}</span></span>
              </label>
            ))}
          </div>
        </>
      ) : <p style={hint}>{query ? 'No report matches the search.' : 'Every report has been added.'}</p>}

      <div className="form-group" style={{ maxWidth: '420px' }}>
        <label>WhatsApp numbers for the reports being added (optional)</label>
        <textarea rows={3} value={numbers} onChange={e => setNumbers(e.target.value)} placeholder="One per line. You can also set numbers per branch." />
        {invalid.length > 0 && <p style={{ ...hint, color: 'var(--error)' }}>Invalid: {invalid.join(', ')}</p>}
      </div>

      <div style={{ display: 'flex', gap: '8px' }}>
        <button onClick={() => onAdd(picked, numbers)} disabled={!picked.length || invalid.length > 0} className="btn-primary" style={{ padding: '8px 18px', fontSize: '12px' }}>
          Add Selected ({picked.length})
        </button>
        <button onClick={onClose} className="btn-secondary" style={{ padding: '8px 18px', fontSize: '12px' }}>Cancel</button>
      </div>
    </div>
  );
}
