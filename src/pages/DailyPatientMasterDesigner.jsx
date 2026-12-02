import React, { useState, useEffect, useRef } from 'react';
import { db } from '../firebase/config';
import { collection, getDocs, addDoc, doc, setDoc, deleteDoc, updateDoc, arrayUnion, arrayRemove } from 'firebase/firestore';
import XLSX from '../utils/xlsxSafe';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Save, Trash2, Plus, ArrowLeft, Loader2, CheckCircle2, Upload, ClipboardList } from 'lucide-react';
import ModernModal from '../components/ModernModal';
import MultiSelectCheckboxDropdown from '../components/MultiSelectCheckboxDropdown';
import { DEFAULT_TREATMENT_TIMINGS, STATUS_META } from '../utils/dailyPatientMaster';

const DEFAULT_FORM = {
  name: '',
  reportTitle: 'Daily Patient Master',
  patientCol: '',
  doctorCol: '',
  treatmentCol: '',
  checkInCol: '',
  checkOutCol: '',
  dateCol: '',
  branchCol: '',
  startHour: 6,
  endHour: 20,
  toleranceMin: 0,
  treatmentTimings: DEFAULT_TREATMENT_TIMINGS,
  globalFilters: [],
};

const FILTER_OPERATORS = [
  { value: '==', label: 'Equals any of' },
  { value: '!=', label: 'Not equal to any of' },
  { value: 'contains', label: 'Contains any of' },
  { value: 'not_contains', label: 'Does not contain' },
];

const COLUMN_FIELDS = [
  { key: 'patientCol',   label: 'Patient column *',          hint: 'One row per patient per day.' },
  { key: 'doctorCol',    label: 'Doctor column *',           hint: 'First two letters of the doctor name are plotted (three if two doctors clash).' },
  { key: 'treatmentCol', label: 'Treatment column *',        hint: 'First letter of the treatment is plotted; its name is matched with the defined times below.' },
  { key: 'checkInCol',   label: 'Check-in time column *',    hint: 'Start of the appointment. Also used for the date if no date column is set.' },
  { key: 'checkOutCol',  label: 'Check-out time column',     hint: 'End of the appointment. If empty, a second time inside the check-in cell is used.' },
  { key: 'dateCol',      label: 'Date column (optional)',    hint: 'Leave empty if the date is part of the check-in column.' },
  { key: 'branchCol',    label: 'Branch column (optional)',  hint: 'Branch name is shown in brackets in the report title.' },
];

export default function DailyPatientMasterDesigner() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const templateIdFromUrl = searchParams.get('id');

  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState(templateIdFromUrl || '');
  const [formData, setFormData] = useState(DEFAULT_FORM);
  const [masterHeaders, setMasterHeaders] = useState([]);
  const [masterColumnValues, setMasterColumnValues] = useState({});
  const [categories, setCategories] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const fileRef = useRef(null);
  const [modal, setModal] = useState({ isOpen: false, title: '', message: '', type: 'info', mode: 'alert', confirmText: 'Confirm', onConfirm: null });
  const closeModal = () => setModal(p => ({ ...p, isOpen: false }));

  useEffect(() => { fetchTemplates(); fetchCategories(); }, []);
  useEffect(() => {
    if (templates.length > 0 && templateIdFromUrl) loadTemplate(templateIdFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates, templateIdFromUrl, categories]);

  const fetchCategories = async () => {
    try {
      const snap = await getDocs(collection(db, 'reportCategories'));
      setCategories(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (err) { console.error(err); }
  };

  const fetchTemplates = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(collection(db, 'templates'));
      setTemplates(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t.type === 'daily_patient_master'));
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const loadTemplate = (id) => {
    const t = templates.find(x => x.id === id);
    if (!t) return;
    setFormData({ ...DEFAULT_FORM, ...t });
    setMasterHeaders(t.masterHeaders || []);
    setMasterColumnValues(t.masterColumnValues || {});
    setSelectedCategoryId(categories.find(c => (c.templateIds || []).includes(id))?.id || '');
  };

  const updateCategoryAssignment = async (templateId) => {
    const oldCat = categories.find(c => (c.templateIds || []).includes(templateId));
    if (oldCat?.id === selectedCategoryId) return;
    if (oldCat) await updateDoc(doc(db, 'reportCategories', oldCat.id), { templateIds: arrayRemove(templateId) });
    if (selectedCategoryId) await updateDoc(doc(db, 'reportCategories', selectedCategoryId), { templateIds: arrayUnion(templateId) });
    fetchCategories();
  };

  const handleSave = async () => {
    const err = (message) => setModal({ isOpen: true, title: 'Validation Error', message, type: 'danger', mode: 'alert', onConfirm: null });
    if (!formData.name.trim()) return err('Template name is required.');
    if (!formData.patientCol || !formData.doctorCol || !formData.treatmentCol || !formData.checkInCol) return err('Patient, Doctor, Treatment and Check-in time columns are required.');
    const sh = parseInt(formData.startHour, 10), eh = parseInt(formData.endHour, 10);
    if (isNaN(sh) || isNaN(eh) || sh < 0 || eh > 24 || eh <= sh) return err('Closing hour must be later than the opening hour (0-24).');
    const timings = (formData.treatmentTimings || []).filter(t => t.keyword.trim());
    if (timings.some(t => !(parseFloat(t.minutes) > 0))) return err('Every treatment timing needs minutes greater than 0.');
    setIsSaving(true);
    try {
      const payload = {
        ...formData, startHour: sh, endHour: eh,
        toleranceMin: Math.max(0, parseFloat(formData.toleranceMin) || 0),
        treatmentTimings: timings.map(t => ({ ...t, keyword: t.keyword.trim(), minutes: parseFloat(t.minutes) })),
        type: 'daily_patient_master', masterHeaders, masterColumnValues, updatedAt: new Date().toISOString(),
      };
      delete payload.id;
      if (selectedTemplateId) {
        await setDoc(doc(db, 'templates', selectedTemplateId), payload);
        await updateCategoryAssignment(selectedTemplateId);
      } else {
        const ref = await addDoc(collection(db, 'templates'), payload);
        setSelectedTemplateId(ref.id);
        await updateCategoryAssignment(ref.id);
      }
      setSaveStatus('Saved!');
      await fetchTemplates();
      setTimeout(() => setSaveStatus(''), 3000);
    } catch (e) {
      setModal({ isOpen: true, title: 'Save Error', message: e.message, type: 'danger', mode: 'alert', onConfirm: null });
    } finally { setIsSaving(false); }
  };

  const handleDelete = () => {
    if (!selectedTemplateId) return;
    setModal({
      isOpen: true, title: 'Delete Template', type: 'warning', mode: 'confirm', confirmText: 'Delete',
      message: `Are you sure you want to delete "${formData.name}"? This cannot be undone.`,
      onConfirm: async () => {
        await deleteDoc(doc(db, 'templates', selectedTemplateId));
        setSelectedTemplateId('');
        setFormData(DEFAULT_FORM);
        setMasterHeaders([]);
        setMasterColumnValues({});
        await fetchTemplates();
        closeModal();
      },
    });
  };

  const handleSampleFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const wb = XLSX.read(ev.target.result);
        const ws = wb.Sheets[wb.SheetNames[0]];
        const json = XLSX.utils.sheet_to_json(ws, { header: 1 });
        if (json.length > 0) {
          const headers = json[0].filter(Boolean).map(String);
          setMasterHeaders(headers);
          const colVals = {};
          headers.forEach((h, idx) => {
            const vals = new Set();
            for (let r = 1; r < json.length; r++) {
              const v = json[r][idx];
              if (v !== undefined && v !== null && v !== '') vals.add(String(v).trim());
            }
            colVals[h] = [...vals].sort((a, b) => a.localeCompare(b)).slice(0, 500);
          });
          setMasterColumnValues(colVals);
        }
      } catch (err) { console.error(err); }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const setField = (k, v) => setFormData(p => ({ ...p, [k]: v }));
  const addFilter = () => setFormData(p => ({ ...p, globalFilters: [...(p.globalFilters || []), { id: `gf_${Date.now()}`, conditionCol: '', operator: '==', conditionVals: [] }] }));
  const updateFilter = (id, u) => setFormData(p => ({ ...p, globalFilters: (p.globalFilters || []).map(f => f.id === id ? { ...f, ...u } : f) }));
  const removeFilter = (id) => setFormData(p => ({ ...p, globalFilters: (p.globalFilters || []).filter(f => f.id !== id) }));
  const addTiming = () => setFormData(p => ({ ...p, treatmentTimings: [...(p.treatmentTimings || []), { id: `tt_${Date.now()}`, keyword: '', minutes: 30 }] }));
  const updateTiming = (id, u) => setFormData(p => ({ ...p, treatmentTimings: p.treatmentTimings.map(t => t.id === id ? { ...t, ...u } : t) }));
  const removeTiming = (id) => setFormData(p => ({ ...p, treatmentTimings: p.treatmentTimings.filter(t => t.id !== id) }));

  if (loading) return <div className="loading-screen"><Loader2 className="spinner" size={32} /> Loading Daily Patient Master Designer...</div>;

  const colOptions = masterHeaders.length ? masterHeaders : null;
  const treatmentValues = masterColumnValues[formData.treatmentCol] || [];

  return (
    <div style={{ padding: '0 20px', minHeight: 'calc(100vh - 100px)', color: 'var(--text-main)' }}>
      <header className="page-header" style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <button onClick={() => navigate('/templates')} className="btn-secondary" style={{ padding: '8px', borderRadius: '50%', background: 'var(--glass-bg)', border: '1px solid var(--border)' }}><ArrowLeft size={18} /></button>
              <ClipboardList size={32} color="var(--primary)" /> Daily Patient Master Designer
            </h1>
            <p className="page-description">One sheet per day: patients in rows, hourly time slots in columns. Each appointment is plotted as Doctor code - Treatment letter and shaded by comparing the actual time with the time you define for the treatment.</p>
          </div>
          <div style={{ display: 'flex', gap: '12px' }}>
            {selectedTemplateId && (
              <button onClick={handleDelete} className="btn-secondary" style={{ padding: '12px 20px', gap: '8px', color: 'var(--error)', border: '1px solid var(--error)' }}><Trash2 size={18} /> Delete</button>
            )}
            <button onClick={handleSave} disabled={isSaving} className="btn-primary modern-icon-box" style={{ minWidth: '160px', padding: '12px 24px', gap: '8px', background: 'var(--primary)', color: 'white' }}>
              {isSaving ? <Loader2 className="spinner" size={18} /> : (saveStatus ? <CheckCircle2 size={18} /> : <Save size={18} />)}
              {saveStatus || (selectedTemplateId ? 'Update Template' : 'Save Template')}
            </button>
          </div>
        </div>
      </header>

      <div style={{ display: 'grid', gridTemplateColumns: '360px 1fr', gap: '24px', alignItems: 'start' }}>
        <div className="glass" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div className="form-group">
            <label>Load Existing Template</label>
            <select value={selectedTemplateId} onChange={e => {
              setSelectedTemplateId(e.target.value);
              if (e.target.value) loadTemplate(e.target.value);
              else { setFormData(DEFAULT_FORM); setMasterHeaders([]); setMasterColumnValues({}); setSelectedCategoryId(''); }
            }}>
              <option value="">+ Create New Daily Patient Master</option>
              {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Template Name *</label>
            <input value={formData.name} onChange={e => setField('name', e.target.value)} placeholder="e.g. Daily Patient Master" />
          </div>
          <div className="form-group">
            <label>Report Category</label>
            <select value={selectedCategoryId} onChange={e => setSelectedCategoryId(e.target.value)}>
              <option value="">— No Category —</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Report Title</label>
            <input value={formData.reportTitle} onChange={e => setField('reportTitle', e.target.value)} />
          </div>

          <div>
            <p style={{ fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', color: 'var(--secondary)', marginBottom: '8px' }}>Column Detection</p>
            <button onClick={() => fileRef.current?.click()} className="btn-secondary" style={{ padding: '8px 14px', fontSize: '11px', gap: '6px', width: '100%' }}>
              <Upload size={12} /> Load Sample File (Auto-detect Columns)
            </button>
            <input type="file" ref={fileRef} style={{ display: 'none' }} accept=".xlsx,.xls,.csv" onChange={handleSampleFile} />
            {masterHeaders.length > 0 && <p style={{ fontSize: '10px', color: 'var(--success)', marginTop: '6px' }}>✓ {masterHeaders.length} columns detected</p>}
          </div>

          <div style={{ padding: '14px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p style={{ fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', color: 'var(--secondary)' }}>Excel Columns</p>
            {COLUMN_FIELDS.map(f => (
              <div className="form-group" key={f.key}>
                <label style={{ fontSize: '12px' }}>{f.label}</label>
                {colOptions ? (
                  <select value={formData[f.key]} onChange={e => setField(f.key, e.target.value)}>
                    <option value="">— None —</option>
                    {formData[f.key] && !colOptions.includes(formData[f.key]) && <option value={formData[f.key]}>{formData[f.key]}</option>}
                    {colOptions.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                ) : (
                  <input value={formData[f.key]} onChange={e => setField(f.key, e.target.value)} placeholder="Column header (or load a sample file)" />
                )}
                <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>{f.hint}</p>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div className="glass" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase' }}>Treatment Timings (defined time per treatment)</p>
              <button onClick={addTiming} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Treatment</button>
            </div>
            {(formData.treatmentTimings || []).length === 0 && (
              <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>No timings defined. All completed appointments will be shaded grey.</p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {(formData.treatmentTimings || []).map(t => (
                <div key={t.id} style={{ display: 'grid', gridTemplateColumns: '2fr 140px 32px', gap: '12px', alignItems: 'end' }}>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Treatment contains the word</label>
                    <input list={`tt-${t.id}`} value={t.keyword} onChange={e => updateTiming(t.id, { keyword: e.target.value })} placeholder="e.g. Review, Fitness" />
                    <datalist id={`tt-${t.id}`}>{treatmentValues.map(v => <option key={v} value={v} />)}</datalist>
                  </div>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Defined minutes</label>
                    <input type="number" min="1" value={t.minutes} onChange={e => updateTiming(t.id, { minutes: e.target.value })} /></div>
                  <button onClick={() => removeTiming(t.id)} className="btn-secondary" title="Remove" style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <div className="form-group" style={{ marginTop: '16px', maxWidth: '260px' }}>
              <label style={{ fontSize: '11px' }}>Allowed difference (± minutes, 0 = exact)</label>
              <input type="number" min="0" value={formData.toleranceMin} onChange={e => setField('toleranceMin', e.target.value)} />
            </div>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px' }}>Actual time = check-out minus check-in. If a treatment name matches several words, the longest word is used.</p>
          </div>

          <div className="glass" style={{ padding: '20px' }}>
            <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', marginBottom: '14px' }}>Time Frame</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px' }}>
              <div className="form-group"><label>First slot starts at (hour, 24h)</label><input type="number" min="0" max="23" value={formData.startHour} onChange={e => setField('startHour', e.target.value)} /></div>
              <div className="form-group"><label>Last slot ends at (hour, 24h)</label><input type="number" min="1" max="24" value={formData.endHour} onChange={e => setField('endHour', e.target.value)} /></div>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px' }}>Hourly slots: 6 = 6 AM, 20 = 8 PM gives 6 AM-7 AM … 7 PM-8 PM.</p>
          </div>

          <div className="glass" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase' }}>Global Filters {(formData.globalFilters || []).length > 0 && `(${formData.globalFilters.length})`}</p>
              <button onClick={addFilter} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Filter</button>
            </div>
            {(formData.globalFilters || []).length === 0 && (
              <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>No filters. Every row of the uploaded file is used.</p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {(formData.globalFilters || []).map(f => (
                <div key={f.id} style={{ display: 'grid', gridTemplateColumns: '1fr 180px 2fr 32px', gap: '12px', alignItems: 'start', padding: '12px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px' }}>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Column</label>
                    {colOptions ? (
                      <select value={f.conditionCol} onChange={e => updateFilter(f.id, { conditionCol: e.target.value, conditionVals: [] })}>
                        <option value="">— Select column —</option>
                        {f.conditionCol && !colOptions.includes(f.conditionCol) && <option value={f.conditionCol}>{f.conditionCol}</option>}
                        {colOptions.map(h => <option key={h} value={h}>{h}</option>)}
                      </select>
                    ) : (
                      <input value={f.conditionCol} onChange={e => updateFilter(f.id, { conditionCol: e.target.value })} placeholder="Column header" />
                    )}
                  </div>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Condition</label>
                    <select value={f.operator} onChange={e => updateFilter(f.id, { operator: e.target.value })}>
                      {FILTER_OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', display: 'block', marginBottom: '6px' }}>Values</label>
                    {f.conditionCol && (masterColumnValues[f.conditionCol] || []).length > 0 ? (
                      <MultiSelectCheckboxDropdown
                        options={masterColumnValues[f.conditionCol]}
                        values={f.conditionVals || []}
                        onChange={vals => updateFilter(f.id, { conditionVals: vals })}
                        placeholder="Select values..."
                      />
                    ) : (
                      <input value={(f.conditionVals || []).join(', ')} onChange={e => updateFilter(f.id, { conditionVals: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} placeholder={f.conditionCol ? 'Type values, comma separated' : 'Choose a column first'} disabled={!f.conditionCol} />
                    )}
                  </div>
                  <button onClick={() => removeFilter(f.id)} className="btn-secondary" title="Remove filter" style={{ padding: '6px', marginTop: '22px', color: 'var(--error)' }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="glass" style={{ padding: '20px' }}>
            <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', marginBottom: '10px' }}>Output Preview</p>
            <div style={{ fontSize: '12px', fontFamily: 'monospace', lineHeight: 1.8, color: 'var(--text-muted)' }}>
              <div>Patient | 6 AM - 7 AM | 7 AM - 8 AM | … | 7 PM - 8 PM</div>
              <div style={{ color: 'var(--text-main)' }}>Ravi K. | An-F | | Sa-R | …</div>
              <div>Doctor code: first 2 letters (3 when two doctors clash) · Treatment: first letter</div>
            </div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '12px' }}>
              {Object.values(STATUS_META).map(m => (
                <span key={m.label} style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ width: '14px', height: '14px', borderRadius: '3px', border: '1px solid var(--border)', background: `#${m.argb.slice(2)}` }} /> {m.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <ModernModal {...modal} onClose={closeModal} />
    </div>
  );
}
