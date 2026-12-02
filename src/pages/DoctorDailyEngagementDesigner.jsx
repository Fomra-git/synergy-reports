import React, { useState, useEffect, useRef } from 'react';
import { db } from '../firebase/config';
import { collection, getDocs, addDoc, doc, setDoc, deleteDoc, updateDoc, arrayUnion, arrayRemove } from 'firebase/firestore';
import { readSampleFiles } from '../utils/sampleHeaders';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Save, Trash2, Plus, ArrowLeft, Loader2, CheckCircle2, Upload, CalendarClock } from 'lucide-react';
import ModernModal from '../components/ModernModal';
import MultiSelectCheckboxDropdown from '../components/MultiSelectCheckboxDropdown';
import { DEFAULT_TREATMENT_DURATIONS } from '../utils/doctorDailyEngagement';

const DEFAULT_FORM = {
  name: '',
  reportTitle: 'Daily Doctor Engagement Report',
  doctorCol: '',
  treatmentCol: '',
  checkInCol: '',
  checkOutCol: '',
  dateCol: '',
  branchCol: '',
  patientCol: '',
  unavailDoctorCol: '',
  unavailDateCol: '',
  unavailFromCol: '',
  unavailToCol: '',
  unavailReasonCol: '',
  treatmentDurations: DEFAULT_TREATMENT_DURATIONS,
  defaultDurationMin: 0,
  defaultFrom: '09:00',
  defaultTo: '18:00',
  doctorShifts: [], // [{ id, doctor, from, to }]
  autoLeave: true,
  globalFilters: [],
};

const FILTER_OPERATORS = [
  { value: '==', label: 'Equals any of' },
  { value: '!=', label: 'Not equal to any of' },
  { value: 'contains', label: 'Contains any of' },
  { value: 'not_contains', label: 'Does not contain' },
];

const COLUMN_FIELDS = [
  { key: 'doctorCol',    label: 'Doctor column *',          hint: 'The common key in every uploaded file. One sheet per doctor.' },
  { key: 'checkInCol',   label: 'Check-in time column *',   hint: 'Appointment start. Used to find missed check-ins; engaged time comes from the treatment category.' },
  { key: 'checkOutCol',  label: 'Check-out time column',    hint: 'A missed check-in or check-out red-flags the day.' },
  { key: 'treatmentCol', label: 'Treatment column *',       hint: 'Mapped to the treatment categories, which set the engaged minutes.' },
  { key: 'patientCol',   label: 'Patient column (optional)', hint: 'Shown in the deviation table below each doctor.' },
  { key: 'dateCol',      label: 'Date column (optional)',   hint: 'Leave empty if the date is part of the check-in column.' },
  { key: 'branchCol',    label: 'Branch column (optional)', hint: 'Shown in the report title.' },
];
const UNAVAIL_FIELDS = [
  { key: 'unavailDoctorCol', label: 'Doctor column (if named differently)' },
  { key: 'unavailDateCol',   label: 'Date column' },
  { key: 'unavailFromCol',   label: 'Unavailable from (time)' },
  { key: 'unavailToCol',     label: 'Unavailable to (time)' },
  { key: 'unavailReasonCol', label: 'Reason / type (optional)' },
];

export default function DoctorDailyEngagementDesigner() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const templateIdFromUrl = searchParams.get('id');

  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState(templateIdFromUrl || '');
  const [formData, setFormData] = useState(DEFAULT_FORM);
  const [masterHeaders, setMasterHeaders] = useState([]);
  const [masterColumnValues, setMasterColumnValues] = useState({});
  const [unavailHeaders, setUnavailHeaders] = useState([]);
  const [unavailColumnValues, setUnavailColumnValues] = useState({});
  const [unavailSampleName, setUnavailSampleName] = useState('');
  const [categories, setCategories] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const fileRef = useRef(null);
  const unavailFileRef = useRef(null);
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
      setTemplates(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t.type === 'doctor_daily_engagement'));
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const loadTemplate = (id) => {
    const t = templates.find(x => x.id === id);
    if (!t) return;
    setFormData({ ...DEFAULT_FORM, ...t });
    setMasterHeaders(t.masterHeaders || []);
    setMasterColumnValues(t.masterColumnValues || {});
    setUnavailHeaders(t.unavailHeaders || []);
    setUnavailColumnValues(t.unavailColumnValues || {});
    setUnavailSampleName(t.unavailSampleName || '');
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
    if (!formData.doctorCol || !formData.checkInCol) return err('Doctor and Check-in time columns are required.');
    if (!formData.defaultFrom || !formData.defaultTo || formData.defaultTo <= formData.defaultFrom) return err('The default shift end time must be later than its start time.');
    if ((formData.doctorShifts || []).some(d => d.doctor && (!d.from || !d.to || d.to <= d.from))) return err('Every doctor shift needs a "to" time later than its "from" time.');
    if (!formData.treatmentCol) return err('The Treatment column is required: engaged time is calculated from the treatment category.');
    const timings = (formData.treatmentDurations || []).filter(t => t.keyword.trim());
    if (!timings.length) return err('Add at least one treatment category with its minutes.');
    if ((formData.treatmentDurations || []).some(t => !t.keyword.trim() && (t.values || []).length)) return err('Every treatment category with mapped treatments needs a name.');
    if (timings.some(t => !(parseFloat(t.minutes) > 0))) return err('Every treatment category needs minutes greater than 0.');
    setIsSaving(true);
    try {
      const payload = {
        ...formData,
        defaultDurationMin: Math.max(0, parseInt(formData.defaultDurationMin, 10) || 0),
        treatmentDurations: timings.map(t => ({ ...t, keyword: t.keyword.trim(), values: (t.values || []).map(v => v.trim()).filter(Boolean), minutes: parseFloat(t.minutes) })),
        doctorShifts: (formData.doctorShifts || []).filter(d => d.doctor),
        type: 'doctor_daily_engagement', masterHeaders, masterColumnValues, unavailHeaders, unavailColumnValues, unavailSampleName, updatedAt: new Date().toISOString(),
      };
      delete payload.id;
      delete payload.durationToleranceMin; // setting of an earlier version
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
        clearUnavailSample();
        await fetchTemplates();
        closeModal();
      },
    });
  };

  const handleSampleFile = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    try {
      const { headers, colVals } = await readSampleFiles(files);
      setMasterHeaders(headers);
      setMasterColumnValues(colVals);
    } catch (err) { console.error(err); }
  };

  const clearUnavailSample = () => { setUnavailHeaders([]); setUnavailColumnValues({}); setUnavailSampleName(''); };

  const handleUnavailSampleFile = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const fail = (message) => setModal({ isOpen: true, title: 'Sample File', message, type: 'danger', mode: 'alert', onConfirm: null });
    try {
      const { headers, colVals } = await readSampleFiles(files);
      if (!headers.length) return fail('No column headers were found in the first sheet of the file.');
      setUnavailHeaders(headers);
      setUnavailColumnValues(colVals);
      setUnavailSampleName(files.map(f => f.name).join(', '));
    } catch (err) { console.error(err); fail('The file could not be read.'); }
  };

  const setField = (k, v) => setFormData(p => ({ ...p, [k]: v }));
  const addFilter = () => setFormData(p => ({ ...p, globalFilters: [...(p.globalFilters || []), { id: `gf_${Date.now()}`, conditionCol: '', operator: '==', conditionVals: [] }] }));
  const updateFilter = (id, u) => setFormData(p => ({ ...p, globalFilters: (p.globalFilters || []).map(f => f.id === id ? { ...f, ...u } : f) }));
  const removeFilter = (id) => setFormData(p => ({ ...p, globalFilters: (p.globalFilters || []).filter(f => f.id !== id) }));
  const addTiming = () => setFormData(p => ({ ...p, treatmentDurations: [...(p.treatmentDurations || []), { id: `td_${Date.now()}`, keyword: '', values: [], minutes: 15 }] }));
  const updateTiming = (id, u) => setFormData(p => ({ ...p, treatmentDurations: p.treatmentDurations.map(t => t.id === id ? { ...t, ...u } : t) }));
  const removeTiming = (id) => setFormData(p => ({ ...p, treatmentDurations: p.treatmentDurations.filter(t => t.id !== id) }));
  const addShift = () => setFormData(p => ({ ...p, doctorShifts: [...(p.doctorShifts || []), { id: `ds_${Date.now()}`, doctor: '', from: p.defaultFrom, to: p.defaultTo }] }));
  const updateShift = (id, u) => setFormData(p => ({ ...p, doctorShifts: p.doctorShifts.map(t => t.id === id ? { ...t, ...u } : t) }));
  const removeShift = (id) => setFormData(p => ({ ...p, doctorShifts: p.doctorShifts.filter(t => t.id !== id) }));

  if (loading) return <div className="loading-screen"><Loader2 className="spinner" size={32} /> Loading Daily Doctor Engagement Designer...</div>;

  const colOptions = masterHeaders.length ? masterHeaders : null;
  // The separate leave sample, when loaded, supplies the unavailability columns.
  const unavailOptions = unavailHeaders.length ? unavailHeaders : colOptions;
  const filterColOptions = masterHeaders.length || unavailHeaders.length ? [...new Set([...masterHeaders, ...unavailHeaders])] : null;
  const filterValues = (col) => [...new Set([...(masterColumnValues[col] || []), ...(unavailColumnValues[col] || [])])];
  const treatmentValues = masterColumnValues[formData.treatmentCol] || [];
  // a treatment belongs to one category, so it is only offered where it is not yet mapped
  const freeTreatments = (own) => treatmentValues.filter(v => (own.values || []).includes(v) || !(formData.treatmentDurations || []).some(t => (t.values || []).includes(v)));

  return (
    <div style={{ padding: '0 20px', minHeight: 'calc(100vh - 100px)', color: 'var(--text-main)' }}>
      <header className="page-header" style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <button onClick={() => navigate('/templates')} className="btn-secondary" style={{ padding: '8px', borderRadius: '50%', background: 'var(--glass-bg)', border: '1px solid var(--border)' }}><ArrowLeft size={18} /></button>
              <CalendarClock size={32} color="var(--primary)" /> Daily Doctor Engagement (Doctor Wise)
            </h1>
            <p className="page-description">Upload one or many Excel files that share the doctor name. For every doctor the report plots, date by date, the in-clinic engagement duration, the unavailable time slots and the leave days, based on the doctor's shift timings.</p>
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
              else { setFormData(DEFAULT_FORM); setMasterHeaders([]); setMasterColumnValues({}); clearUnavailSample(); setSelectedCategoryId(''); }
            }}>
              <option value="">+ Create New Daily Doctor Engagement</option>
              {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Template Name *</label>
            <input value={formData.name} onChange={e => setField('name', e.target.value)} placeholder="e.g. Daily Doctor Engagement - Doctor wise" />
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
              <Upload size={12} /> Load Sample File(s) (Auto-detect Columns)
            </button>
            <input type="file" multiple ref={fileRef} style={{ display: 'none' }} accept=".xlsx,.xls,.csv" onChange={handleSampleFile} />
            {masterHeaders.length > 0 && <p style={{ fontSize: '10px', color: 'var(--success)', marginTop: '6px' }}>✓ {masterHeaders.length} columns detected</p>}
          </div>

          <div style={{ padding: '14px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p style={{ fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', color: 'var(--secondary)' }}>Excel Columns</p>
            {COLUMN_FIELDS.map(f => (
              <div className="form-group" key={f.key}>
                <label style={{ fontSize: '12px' }}>{f.label}</label>
                {colOptions ? (
                  <select value={formData[f.key] || ''} onChange={e => setField(f.key, e.target.value)}>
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

          <div style={{ padding: '14px', background: 'var(--glass-subtle)', border: '1px solid var(--border)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p style={{ fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', color: 'var(--secondary)' }}>Unavailability / Leave Columns</p>
            <p style={{ fontSize: '10px', color: 'var(--text-muted)' }}>For a file that lists when a doctor is not available. Rows without a check-in time are read as unavailability. A row with a date but no from/to time, or a reason containing "leave", counts as a leave day.</p>
            <div>
              <button onClick={() => unavailFileRef.current?.click()} className="btn-secondary" style={{ padding: '8px 14px', fontSize: '11px', gap: '6px', width: '100%' }}>
                <Upload size={12} /> Load Separate Leave Sample File
              </button>
              <input type="file" ref={unavailFileRef} style={{ display: 'none' }} accept=".xlsx,.xls,.csv" onChange={handleUnavailSampleFile} />
              {unavailHeaders.length > 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                  <p style={{ fontSize: '10px', color: 'var(--success)', flex: 1, wordBreak: 'break-word' }}>✓ {unavailHeaders.length} columns from {unavailSampleName}</p>
                  <button onClick={clearUnavailSample} className="btn-secondary" title="Remove leave sample" style={{ padding: '4px', color: 'var(--error)' }}><Trash2 size={12} /></button>
                </div>
              ) : (
                <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '6px' }}>Optional. Without it, the columns of the main sample are listed.</p>
              )}
            </div>
            {UNAVAIL_FIELDS.map(f => (
              <div className="form-group" key={f.key}>
                <label style={{ fontSize: '12px' }}>{f.label}</label>
                {unavailOptions ? (
                  <select value={formData[f.key] || ''} onChange={e => setField(f.key, e.target.value)}>
                    <option value="">— None —</option>
                    {formData[f.key] && !unavailOptions.includes(formData[f.key]) && <option value={formData[f.key]}>{formData[f.key]}</option>}
                    {unavailOptions.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                ) : (
                  <input value={formData[f.key] || ''} onChange={e => setField(f.key, e.target.value)} placeholder="Column header" />
                )}
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div className="glass" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase' }}>Treatment Categories (engaged minutes)</p>
              <button onClick={addTiming} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Category</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {(formData.treatmentDurations || []).map(t => (
                <div key={t.id} style={{ display: 'grid', gridTemplateColumns: '1fr 2fr 110px 32px', gap: '12px', alignItems: 'end' }}>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Category name</label>
                    <input value={t.keyword} onChange={e => updateTiming(t.id, { keyword: e.target.value })} placeholder="e.g. Review, Treatment" />
                  </div>
                  <div><label style={{ fontSize: '11px', display: 'block', marginBottom: '6px' }}>Mapped treatments</label>
                    {treatmentValues.length > 0 ? (
                      <MultiSelectCheckboxDropdown options={freeTreatments(t)} values={t.values || []} onChange={values => updateTiming(t.id, { values })} placeholder="None: matches the category name" />
                    ) : (
                      <input value={(t.values || []).join(',')} onChange={e => updateTiming(t.id, { values: e.target.value.split(',') })} placeholder="Comma separated (or load a sample file)" />
                    )}
                  </div>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Minutes</label>
                    <input type="number" min="1" value={t.minutes} onChange={e => updateTiming(t.id, { minutes: e.target.value })} /></div>
                  <button onClick={() => removeTiming(t.id)} className="btn-secondary" title="Remove" style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <div className="form-group" style={{ marginTop: '16px', maxWidth: '320px' }}>
              <label style={{ fontSize: '11px' }}>Minutes for a treatment that matches no category (only used when no categories are defined; otherwise such treatments are skipped)</label>
              <input type="number" min="0" value={formData.defaultDurationMin} onChange={e => setField('defaultDurationMin', e.target.value)} />
            </div>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px' }}>Engaged time = the minutes of each appointment's category, whatever the check-in and check-out times are. A category with no mapped treatments matches any treatment containing its name.</p>
          </div>

          <div className="glass" style={{ padding: '20px' }}>
            <p style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', marginBottom: '14px' }}>Doctor Shift Timings</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px', maxWidth: '420px' }}>
              <div className="form-group"><label>Default shift from</label><input type="time" value={formData.defaultFrom} onChange={e => setField('defaultFrom', e.target.value)} /></div>
              <div className="form-group"><label>Default shift to</label><input type="time" value={formData.defaultTo} onChange={e => setField('defaultTo', e.target.value)} /></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '18px 0 10px' }}>
              <p style={{ fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', color: 'var(--secondary)' }}>Different shift for a doctor</p>
              <button onClick={addShift} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '11px', gap: '6px' }}><Plus size={12} /> Add Doctor</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {(formData.doctorShifts || []).map(d => (
                <div key={d.id} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 32px', gap: '12px', alignItems: 'end' }}>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>Doctor</label>
                    <input list={`ds-${d.id}`} value={d.doctor} onChange={e => updateShift(d.id, { doctor: e.target.value })} placeholder="Doctor name as in the file" />
                    <datalist id={`ds-${d.id}`}>{(masterColumnValues[formData.doctorCol] || []).map(v => <option key={v} value={v} />)}</datalist></div>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>From</label><input type="time" value={d.from} onChange={e => updateShift(d.id, { from: e.target.value })} /></div>
                  <div className="form-group"><label style={{ fontSize: '11px' }}>To</label><input type="time" value={d.to} onChange={e => updateShift(d.id, { to: e.target.value })} /></div>
                  <button onClick={() => removeShift(d.id)} className="btn-secondary" title="Remove" style={{ padding: '6px', color: 'var(--error)' }}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '16px', fontSize: '12px' }}>
              <input type="checkbox" checked={formData.autoLeave !== false} onChange={e => setField('autoLeave', e.target.checked)} />
              Treat a working day with no appointments as a leave day
            </label>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px' }}>Doctors not listed use the default shift. Sundays are weekly off. Engagement and unavailable slots are counted inside the shift only.</p>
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
                    {filterColOptions ? (
                      <select value={f.conditionCol} onChange={e => updateFilter(f.id, { conditionCol: e.target.value, conditionVals: [] })}>
                        <option value="">— Select column —</option>
                        {f.conditionCol && !filterColOptions.includes(f.conditionCol) && <option value={f.conditionCol}>{f.conditionCol}</option>}
                        {filterColOptions.map(h => <option key={h} value={h}>{h}</option>)}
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
                    {f.conditionCol && filterValues(f.conditionCol).length > 0 ? (
                      <MultiSelectCheckboxDropdown
                        options={filterValues(f.conditionCol)}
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
              <div>Summary sheet: all doctors (present / leave days, engaged, unavailable, idle, %, red-flag days, deviations)</div>
              <div>One sheet per doctor:</div>
              <div>Date | Day | Status | Shift | Appts | Engaged | Unavailable slots | Unavail. | Idle | % | Notes</div>
              <div style={{ color: 'var(--text-main)' }}>02/04/2026 | Thu | Present | 9:00 AM - 6:00 PM | 12 | 5:15 | 1:00 PM - 2:00 PM (Lunch) | 1:00 | 2:45 | 65.6%</div>
              <div style={{ color: 'var(--text-main)' }}>03/04/2026 | Fri | Leave</div>
              <div style={{ marginTop: '8px' }}>A day with a missed check-in / check-out is red with a note. Below each doctor: check-in / check-out deviations only</div>
              <div>Date | Day | Patient | Treatment | Check-in | Check-out | Deviation | Category | Engaged (min)</div>
            </div>
          </div>
        </div>
      </div>

      <ModernModal {...modal} onClose={closeModal} />
    </div>
  );
}
