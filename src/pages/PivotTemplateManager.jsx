import React, { useState, useEffect, useRef } from 'react';
import { db } from '../firebase/config';
import { collection, query, getDocs, addDoc, updateDoc, doc, deleteDoc, arrayUnion, arrayRemove } from 'firebase/firestore';
import { 
  FileSpreadsheet, 
  Search, 
  Plus, 
  Trash2, 
  Save, 
  X, 
  ArrowLeft,
  GripVertical,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Upload, 
  BarChart4, 
  Settings2, 
  Table as TableIcon,
  Calculator,
  ArrowUp,
  ArrowDown,
  Layers,
  Filter,
  ListFilter,
  ChevronRight,
  Database,
  Layout,
  Sparkles,
  Check,
  Keyboard,
  List,
  Calendar
} from 'lucide-react';
import XLSX from '../utils/xlsxSafe';
import { useNavigate, useSearchParams } from 'react-router-dom';
import SearchableDropdown from '../components/SearchableDropdown';
import ModernModal from '../components/ModernModal';
import FormulaBuilder from '../components/FormulaBuilder';
import MultiSelectDropdown from '../components/MultiSelectDropdown';
import ChartConfigPanel from '../components/ChartConfigPanel';
import ConstantCheckPanel from '../components/ConstantCheckPanel';
import CustomFieldsEditor from '../components/CustomFieldsEditor';
import DualFileConfig from '../components/DualFileConfig';

export default function PivotTemplateManager() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const templateIdFromUrl = searchParams.get('id');
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [masterHeaders, setMasterHeaders] = useState([]);
  const [masterUniqueValues, setMasterUniqueValues] = useState({});
  const [activeTab, setActiveTab] = useState('settings'); // 'settings' | 'filters'
  const [categories, setCategories] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    type: 'pivot',
    rowField: '',
    colField: '',
    rowFieldTransforms: { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
    colFieldTransforms: { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
    pivotColumns: [], // { id, type: 'property'|'aggregation'|'formula', source, operation, displayName, formula, findText, replaceWith, simplifyDate, simplifyTime, normalizeMonth, normalizeWeek }
    globalFilters: [], // { conditionCol, operator, conditionVals }
    outputFilters: [], // { conditionCol, operator, conditionVals }
    isGlobalFilterEnabled: true,
    isOutputFilterEnabled: true,
    fileNameFormat: 'Pivot_Report_{date}',
    isHeaderEnabled: false,
    headerConfig: { type: 'custom', text: '', sourceCol: '' },
    isPivotSummaryEnabled: false,
    isRowTotalEnabled: false,
    isFlatList: false,
    mergePropertyCol: false,
    mergeByCol: '',
    sortConfig: { enabled: false, column: '', direction: 'asc', type: 'auto' },
    chartConfigs: [],
    customFields: [], // [{ id, label, column }] — prompts shown during Custom Report generation
  });

  const [modal, setModal] = useState({
    isOpen: false,
    title: '',
    message: '',
    type: 'info',
    mode: 'alert',
    confirmText: 'Confirm',
    onConfirm: null
  });

  const [showRowTransforms, setShowRowTransforms] = useState(false);
  const [showColTransforms, setShowColTransforms] = useState(false);

  const fileInputRef = useRef(null);

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      try {
        const [tplSnap, catSnap] = await Promise.all([
          getDocs(query(collection(db, 'templates'))),
          getDocs(collection(db, 'reportCategories')),
        ]);
        setTemplates(tplSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t.type === 'pivot'));
        setCategories(catSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (err) { console.error('Error loading data:', err); }
      finally { setLoading(false); }
    };
    init();
  }, []);

  const fetchCategories = async () => {
    try {
      const snap = await getDocs(collection(db, 'reportCategories'));
      setCategories(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (err) { console.error('Error fetching categories:', err); }
  };

  // Handle deep-linking / direct template load
  useEffect(() => {
    if (templates.length > 0 && templateIdFromUrl) {
      const template = templates.find(t => t.id === templateIdFromUrl);
      if (template && template.type !== 'pivot') {
        navigate(`/visual-mapper?id=${templateIdFromUrl}`, { replace: true });
        return;
      }
      setSelectedTemplateId(templateIdFromUrl);
      loadTemplate(templateIdFromUrl);
    }
  }, [templates, templateIdFromUrl, navigate]);

  const fetchTemplates = async () => {
    setLoading(true);
    try {
      const q = query(collection(db, 'templates'));
      const snapshot = await getDocs(q);
      // Filter only pivot templates or all? 
      // User says "save as template to generate reports", so they might want to see them in the same list.
      // We filter for type: 'pivot' to edit them here.
      const allTemplates = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setTemplates(allTemplates.filter(t => t.type === 'pivot'));
    } catch (err) {
      console.error('Error fetching templates:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadTemplate = (id) => {
    if (!id) {
      setFormData({
        name: '',
        description: '',
        type: 'pivot',
        rowField: '',
        colField: '',
        pivotColumns: [],
        rowFieldTransforms: { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
        colFieldTransforms: { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
      });
      setSelectedCategoryId('');
      return;
    }
    const t = templates.find(temp => temp.id === id);
    if (t) {
      // Migration 1: old valueFields to pivotColumns
      let cols = t.pivotColumns || [];
      if (cols.length === 0 && t.valueFields && t.valueFields.length > 0) {
        cols = t.valueFields.map((vf, i) => ({
          id: `legacy-${i}`,
          type: 'aggregation',
          ...vf
        }));
      }

      // Migration 2: Inject grouping column if not in list
      if (t.rowField && !cols.some(c => c.type === 'grouping')) {
        cols = [{
          id: 'grp-legacy',
          type: 'grouping',
          source: t.rowField,
          displayName: t.rowField
        }, ...cols];
      }

      setFormData({
        ...t,
        pivotColumns: cols,
        globalFilters: t.globalFilters || [],
        outputFilters: t.outputFilters || [],
        isGlobalFilterEnabled: t.isGlobalFilterEnabled !== false,
        isOutputFilterEnabled: t.isOutputFilterEnabled !== false,
        rowFieldTransforms: t.rowFieldTransforms || { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
        colFieldTransforms: t.colFieldTransforms || { findText: '', replaceWith: '', simplifyDate: false, simplifyTime: false, normalizeMonth: false, normalizeWeek: false },
        fileNameFormat: t.fileNameFormat || 'Pivot_Report_{date}',
        isHeaderEnabled: !!t.isHeaderEnabled,
        headerConfig: t.headerConfig || { type: 'custom', text: '', sourceCol: '' },
        isPivotSummaryEnabled: !!t.isPivotSummaryEnabled,
        isRowTotalEnabled: !!t.isRowTotalEnabled,
        isFlatList: !!t.isFlatList,
        mergePropertyCol: !!t.mergePropertyCol,
        mergeByCol: t.mergeByCol || '',
        sortConfig: t.sortConfig || { enabled: false, column: '', direction: 'asc', type: 'auto' },
        chartConfigs: t.chartConfigs || [],
        customFields: t.customFields || [],
        // Initialize isManual for old templates
        globalFilters: (t.globalFilters || []).map(f => ({ ...f, isManual: f.isManual || false })),
        outputFilters: (t.outputFilters || []).map(f => ({ ...f, isManual: f.isManual || false })),
        pivotColumns: cols.map(c => ({
          ...c,
          rowFilters: (c.rowFilters || []).map(f => ({ ...f, isManual: f.isManual || false }))
        }))
      });
      setSelectedCategoryId(categories.find(c => (c.templateIds || []).includes(id))?.id || '');
    }
  };

  const updateCategoryAssignment = async (templateId) => {
    const oldCat = categories.find(c => (c.templateIds || []).includes(templateId));
    if (oldCat?.id === selectedCategoryId) return;
    if (oldCat) await updateDoc(doc(db, 'reportCategories', oldCat.id), { templateIds: arrayRemove(templateId) });
    if (selectedCategoryId) await updateDoc(doc(db, 'reportCategories', selectedCategoryId), { templateIds: arrayUnion(templateId) });
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
      if (rows.length === 0) return;
      
      // Auto-detect header row (first row with significant data)
      const headerRow = rows.find(r => r.filter(c => c !== null && c !== '').length > 2) || rows[0];
      const headers = headerRow.map(h => String(h || "").trim());
      setMasterHeaders(headers.filter(h => h));

      // Extract unique values for filters
      const json = XLSX.utils.sheet_to_json(worksheet);
      const uniques = {};
      headers.forEach(h => {
        if (!h) return;
        const vals = [...new Set(json.map(r => r[h]).filter(v => v !== undefined && v !== null && v !== ''))];
        uniques[h] = vals.slice(0, 100).map(String); // capped for performance
      });
      setMasterUniqueValues(uniques);

    } catch (err) {
      console.error('File read error:', err);
      setModal({
        isOpen: true,
        title: 'Upload Error',
        message: 'Could not read the Excel file. Please ensure it is a valid .xlsx or .csv file.',
        type: 'danger',
        mode: 'alert',
        confirmText: 'OK'
      });
    }
  };

  const handleSave = async () => {
    if (!formData.name) {
      setModal({
        isOpen: true,
        title: 'Missing Name',
        message: 'Please provide a name for this pivot template.',
        type: 'warning',
        mode: 'alert',
        confirmText: 'Got it'
      });
      return;
    }
    if (!formData.rowField) {
      setModal({
        isOpen: true,
        title: 'Requirements',
        message: 'A pivot report needs at least one Row Field to group data.',
        type: 'warning',
        mode: 'alert',
        confirmText: 'OK'
      });
      return;
    }

    setIsSaving(true);
    setSaveStatus('Saving...');
    try {
      if (selectedTemplateId) {
        await updateDoc(doc(db, 'templates', selectedTemplateId), {
          ...formData,
          updatedAt: new Date().toISOString()
        });
        await updateCategoryAssignment(selectedTemplateId);
      } else {
        const docRef = await addDoc(collection(db, 'templates'), {
          ...formData,
          createdAt: new Date().toISOString()
        });
        setSelectedTemplateId(docRef.id);
        await updateCategoryAssignment(docRef.id);
      }
      setSaveStatus('Success!');
      fetchTemplates();
      setTimeout(() => setSaveStatus(''), 3000);
    } catch (err) {
      console.error('Save error:', err);
      setSaveStatus('Error');
    } finally {
      setIsSaving(false);
    }
  };

  const addPivotColumn = (type) => {
    const newCol = {
      id: Date.now().toString(),
      type,
      displayName: '',
      source: '', 
      operation: type === 'aggregation' ? 'sum' : '', 
      formula: '',
      showTotal: true,
      findText: '',
      replaceWith: '',
      simplifyDate: false,
      simplifyTime: false,
      normalizeWeek: false,
      rowFilters: [], // per-column row filter conditions
      valueFilters: [] // per-column source value filter conditions
    };

    setFormData(prev => ({
      ...prev,
      pivotColumns: [...prev.pivotColumns, newCol]
    }));
  };

  // --- PER-COLUMN ROW FILTER HANDLERS ---
  const addColRowFilter = (colId) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c =>
        c.id === colId
          ? { ...c, rowFilters: [...(c.rowFilters || []), { conditionCol: '', operator: '==', conditionVals: [], isManual: false }] }
          : c
      )
    }));
  };

  const removeColRowFilter = (colId, filterIdx) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c =>
        c.id === colId
          ? { ...c, rowFilters: (c.rowFilters || []).filter((_, i) => i !== filterIdx) }
          : c
      )
    }));
  };

  const updateColRowFilter = (colId, filterIdx, field, value) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c => {
        if (c.id !== colId) return c;
        const newFilters = [...(c.rowFilters || [])];
        newFilters[filterIdx] = { ...newFilters[filterIdx], [field]: value };
        return { ...c, rowFilters: newFilters };
      })
    }));
  };

  // --- PER-COLUMN VALUE FILTER HANDLERS ---
  const addColValueFilter = (colId) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c =>
        c.id === colId
          ? { ...c, valueFilters: [...(c.valueFilters || []), { operator: '==', value: '', valueTo: '' }] }
          : c
      )
    }));
  };

  const removeColValueFilter = (colId, filterIdx) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c =>
        c.id === colId
          ? { ...c, valueFilters: (c.valueFilters || []).filter((_, i) => i !== filterIdx) }
          : c
      )
    }));
  };

  const updateColValueFilter = (colId, filterIdx, field, value) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c => {
        if (c.id !== colId) return c;
        const newFilters = [...(c.valueFilters || [])];
        newFilters[filterIdx] = { ...newFilters[filterIdx], [field]: value };
        return { ...c, valueFilters: newFilters };
      })
    }));
  };

  const removePivotColumn = (id) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.filter(c => c.id !== id)
    }));
  };

  const updatePivotColumn = (id, field, value) => {
    setFormData(prev => ({
      ...prev,
      pivotColumns: prev.pivotColumns.map(c => c.id === id ? { ...c, [field]: value } : c),
      rowField: field === 'source' && prev.pivotColumns.find(c => c.id === id)?.type === 'grouping' ? value : prev.rowField
    }));
  };

  const moveColumn = (index, direction) => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === formData.pivotColumns.length - 1) return;
    
    const newCols = [...formData.pivotColumns];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    [newCols[index], newCols[targetIndex]] = [newCols[targetIndex], newCols[index]];
    
    setFormData(prev => ({ ...prev, pivotColumns: newCols }));
  };

  // --- FILTER HANDLERS ---
  const addFilter = (listType) => {
    setFormData(prev => ({
      ...prev,
      [listType]: [...(prev[listType] || []), { conditionCol: '', operator: '==', conditionVals: [], isManual: false, mode: 'filter' }]
    }));
  };

  const removeFilter = (listType, index) => {
    setFormData(prev => ({
      ...prev,
      [listType]: prev[listType].filter((_, i) => i !== index)
    }));
  };

  const updateFilter = (listType, index, field, value) => {
    const newList = [...(formData[listType] || [])];
    newList[index] = { ...newList[index], [field]: value };
    setFormData(prev => ({ ...prev, [listType]: newList }));
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '80vh', color: 'var(--text-muted)' }}>
        <Loader2 className="spinner" size={32} /> Initializing Pivot Designer...
      </div>
    );
  }

  return (
    <div className="pivot-designer" style={{ padding: '0 20px', minHeight: 'calc(100vh - 100px)', color: 'var(--text-main)' }}>
      <header className="page-header" style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <button 
                onClick={() => navigate('/templates')}
                className="btn-secondary" 
                style={{ padding: '8px', borderRadius: '50%', background: 'var(--glass-bg)', border: '1px solid var(--border)' }}
                title="Back to Library"
              >
                <ArrowLeft size={18} />
              </button>
              <BarChart4 size={32} color="var(--primary)" /> Pivot Report Designer
            </h1>
            <p className="page-description">Create multi-aggregation grouped reports from your master data.</p>
          </div>
          <div style={{ display: 'flex', gap: '12px' }}>
             <button 
               onClick={handleSave} 
               disabled={isSaving}
               className="btn-primary modern-icon-box"
               style={{ minWidth: '160px', padding: '12px 24px', gap: '8px', background: 'var(--primary)', color: 'white' }}
             >
               {isSaving ? <Loader2 className="spinner" size={18} /> : (saveStatus === 'Success!' ? <CheckCircle2 size={18} /> : <Save size={18} />)}
               {saveStatus || (selectedTemplateId ? 'Update Pivot' : 'Save Pivot')}
             </button>
          </div>
        </div>
      </header>

      <div style={{ display: 'grid', gridTemplateColumns: '400px 1fr', gap: '24px', height: 'calc(100vh - 220px)' }}>
        
        {/* LEFT PANEL: CONFIG */}
        <div className="glass" style={{ padding: 0, display: 'flex', flexDirection: "column", overflow: "hidden" }}>
          
          {/* Tabs Header */}
          <div style={{ display: 'flex', borderBottom: '1px solid var(--border)' }}>
            <button 
              onClick={() => setActiveTab('settings')}
              style={{ 
                flex: 1, padding: '16px', fontSize: '12px', fontWeight: '700', border: 'none', cursor: 'pointer',
                background: activeTab === 'settings' ? 'rgba(99,102,241,0.1)' : 'transparent',
                color: activeTab === 'settings' ? 'var(--primary)' : 'var(--text-muted)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                borderBottom: activeTab === 'settings' ? '2px solid var(--primary)' : 'none'
              }}
            >
              <Settings2 size={16} /> SETUP
            </button>
            <button 
              onClick={() => setActiveTab('filters')}
              style={{ 
                flex: 1, padding: '16px', fontSize: '12px', fontWeight: '700', border: 'none', cursor: 'pointer',
                background: activeTab === 'filters' ? 'rgba(99,102,241,0.1)' : 'transparent',
                color: activeTab === 'filters' ? 'var(--primary)' : 'var(--text-muted)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                borderBottom: activeTab === 'filters' ? '2px solid var(--primary)' : 'none'
              }}
            >
              <Filter size={16} /> FILTERS
            </button>
          </div>

          <div style={{ padding: '24px', flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "24px" }}>
            
            {activeTab === 'settings' ? (
              <>
                <div className="form-group">
                  <label>Load Existing Pivot</label>
                  <select 
                    value={selectedTemplateId} 
                    onChange={(e) => { setSelectedTemplateId(e.target.value); loadTemplate(e.target.value); }}
                  >
                    <option value="">+ Create New Pivot</option>
                    {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>

                <div className="form-group">
                  <label>Pivot Template Name</label>
                  <input 
                    value={formData.name} 
                    onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g., Monthly Sales Summary"
                  />
                </div>

                <div className="form-group">
                  <label>Description (Optional)</label>
                  <textarea
                    value={formData.description}
                    onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    placeholder="What does this report show?"
                    style={{ minHeight: '80px', padding: '12px' }}
                  />
                </div>

                <div className="form-group">
                  <label>Report Category</label>
                  <select value={selectedCategoryId} onChange={e => setSelectedCategoryId(e.target.value)}>
                    <option value="">— No Category —</option>
                    {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>

                {/* FILENAME FORMAT */}
                <div className="form-group" style={{ marginTop: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <FileSpreadsheet size={16} color="var(--primary)" /> Filename Format
                  </label>
                  <input 
                    value={formData.fileNameFormat || ''} 
                    onChange={e => setFormData(prev => ({ ...prev, fileNameFormat: e.target.value }))}
                    placeholder="Pivot_Report_{date}.xlsx"
                    style={{ fontSize: '14px' }}
                  />
                  <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>Tip: Use &#123;date&#125; for automatic timestamp.</p>
                </div>

                {/* REPORT TITLE HEADER */}
                <div style={{ marginTop: '8px', padding: '20px', background: 'var(--glass-subtle)', borderRadius: '16px', border: '1px solid var(--border)' }}>
                   <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '8px', borderBottom: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                         <Settings2 size={16} color="var(--secondary)" />
                         <h4 style={{ fontSize: '14px', fontWeight: '700' }}>Report Title Header</h4>
                      </div>
                      <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                         <input 
                           type="checkbox" 
                           checked={formData.isHeaderEnabled} 
                           onChange={e => setFormData(prev => ({ ...prev, isHeaderEnabled: e.target.checked }))} 
                         /> Enabled
                      </label>
                   </div>

                   {formData.isHeaderEnabled && (
                     <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        <div className="form-group">
                           <label style={{ fontSize: '11px' }}>Title Type</label>
                           <div style={{ display: 'flex', gap: '4px' }}>
                              {['custom', 'mapped'].map(type => (
                                <button
                                  key={type}
                                  onClick={() => setFormData(prev => ({ ...prev, headerConfig: { ...prev.headerConfig, type } }))}
                                  style={{
                                    flex: 1, padding: '6px', borderRadius: '8px', border: '1px solid var(--border)',
                                    background: formData.headerConfig.type === type ? 'var(--primary)' : 'var(--glass-bg)',
                                    color: formData.headerConfig.type === type ? 'white' : 'var(--text-main)',
                                    fontSize: '11px', fontWeight: '600'
                                  }}
                                >
                                  {type}
                                </button>
                              ))}
                           </div>
                        </div>

                        {formData.headerConfig.type === 'custom' ? (
                          <div className="form-group">
                             <input 
                                value={formData.headerConfig.text}
                                onChange={e => setFormData(prev => ({ ...prev, headerConfig: { ...prev.headerConfig, text: e.target.value } }))}
                                placeholder="Header Text"
                                style={{ fontSize: '13px' }}
                             />
                          </div>
                        ) : (
                          <div className="form-group">
                             <SearchableDropdown 
                                options={masterHeaders} 
                                value={formData.headerConfig.sourceCol} 
                                onChange={val => setFormData(prev => ({ ...prev, headerConfig: { ...prev.headerConfig, sourceCol: val } }))}
                                placeholder="Map from First Row..."
                             />
                          </div>
                        )}
                     </div>
                   )}
                </div>

                <div style={{ marginTop: 'auto', padding: '16px', background: 'var(--glass-subtle)', borderRadius: '12px', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h4 style={{ fontSize: '13px', fontWeight: '600' }}>Master Columns</h4>
                    <button onClick={() => fileInputRef.current.click()} className="btn-link" style={{ fontSize: '11px' }}>
                      <Upload size={12} /> Load Headers
                    </button>
                    <input ref={fileInputRef} type="file" hidden accept=".xlsx, .xls, .csv" onChange={handleFileUpload} />
                  </div>
                  <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                    Upload a sample file to populate the column dropdowns below.
                  </p>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
                
                {/* ─── GLOBAL FILTERS (RAW DATA) ─── */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h4 style={{ fontSize: '13px', fontWeight: '700', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Database size={16} /> Master Data Filter
                    </h4>
                    <label className="switch-label" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <input type="checkbox" checked={formData.isGlobalFilterEnabled} onChange={e => setFormData(p => ({...p, isGlobalFilterEnabled: e.target.checked}))} /> Enabled
                    </label>
                  </div>

                  {formData.isGlobalFilterEnabled && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {formData.globalFilters.map((f, i) => (
                        <div key={i} className="glass" style={{ padding: '12px', borderRadius: '12px', border: '1px solid var(--border)', position: 'relative' }}>
                          <button onClick={() => removeFilter('globalFilters', i)} style={{ position: 'absolute', top: '8px', right: '8px', background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer' }}><X size={14} /></button>

                          <div style={{ display: 'flex', gap: '4px', marginBottom: '4px' }}>
                            <button onClick={() => updateFilter('globalFilters', i, 'mode', 'filter')} style={{ padding: '2px 8px', fontSize: '10px', borderRadius: '6px', border: '1px solid var(--border)', background: f.mode !== 'exclude' ? 'var(--primary)' : 'var(--glass-bg)', color: f.mode !== 'exclude' ? 'white' : 'var(--text-muted)', cursor: 'pointer', fontWeight: '700' }}>Filter Rows</button>
                            <button onClick={() => updateFilter('globalFilters', i, 'mode', 'exclude')} style={{ padding: '2px 8px', fontSize: '10px', borderRadius: '6px', border: '1px solid var(--border)', background: f.mode === 'exclude' ? '#CD5C5C' : 'var(--glass-bg)', color: f.mode === 'exclude' ? 'white' : 'var(--text-muted)', cursor: 'pointer', fontWeight: '700' }}>Exclude Column</button>
                          </div>

                          <div className="form-group" style={{ marginBottom: '8px' }}>
                            <SearchableDropdown options={masterHeaders} value={f.conditionCol} onChange={v => updateFilter('globalFilters', i, 'conditionCol', v)} placeholder={f.mode === 'exclude' ? 'Select column to exclude...' : 'Select Field...'} />
                          </div>

                          {f.mode !== 'exclude' && (
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <select value={f.operator} onChange={e => updateFilter('globalFilters', i, 'operator', e.target.value)} style={{ padding: '6px', fontSize: '11px', flex: 1 }}>
                              <option value="==">Equals</option>
                              <option value="!=">Not Equals</option>
                              <option value="contains">Contains</option>
                              <option value="unique">Unique Only</option>
                              <option value="between">Between</option>
                            <option disabled style={{ color: 'var(--text-muted)', fontSize: '10px' }}>── Date ──</option>
                            <option value="this_month">This Month</option>
                            <option value="prev_month">Previous Month</option>
                            <option value="not_seen_within_days">Not Seen Within Days</option>
                            <option disabled style={{ color: 'var(--text-muted)', fontSize: '10px' }}>── Visit ──</option>
                            <option value="repeat_visit">Repeat Visit (Same Day)</option>
                            <option value="value_deviation">Type Deviation (e.g. OP → HV)</option>
                            <option value="no_deviation">No Deviation (Excl. OP → HV)</option>
                            </select>

                            <div style={{ flex: 1.5, position: 'relative' }}>
                              {(f.operator === 'this_month' || f.operator === 'prev_month') ? (
                                <div style={{ fontSize: '11px', color: 'var(--primary)', padding: '4px 6px', background: 'rgba(99,102,241,0.08)', borderRadius: '6px', border: '1px solid rgba(99,102,241,0.2)' }}>
                                  Auto-detects from data
                                </div>
                              ) : f.operator === 'not_seen_within_days' ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                  <input type="number" min="1" placeholder="Days (e.g. 3)" value={f.conditionVals?.[0] || ''} onChange={e => updateFilter('globalFilters', i, 'conditionVals', [e.target.value])} style={{ padding: '6px', fontSize: '11px' }} />
                                  <SearchableDropdown options={masterHeaders} value={f.groupByCol || ''} onChange={v => updateFilter('globalFilters', i, 'groupByCol', v)} placeholder="Patient / Group By Column..." />
                                </div>
                              ) : f.operator === 'repeat_visit' ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                  <SearchableDropdown options={masterHeaders} value={f.clientCol || ''} onChange={v => updateFilter('globalFilters', i, 'clientCol', v)} placeholder="Client / Patient ID Column..." />
                                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                    <span style={{ fontSize: '10px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Min visits/day:</span>
                                    <input type="number" min="2" value={f.minCount || 2} onChange={e => updateFilter('globalFilters', i, 'minCount', parseInt(e.target.value) || 2)} style={{ padding: '6px', fontSize: '11px', width: '60px' }} />
                                  </div>
                                </div>
                              ) : (f.operator === 'value_deviation' || f.operator === 'no_deviation') ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                  <SearchableDropdown options={masterHeaders} value={f.clientCol || ''} onChange={v => updateFilter('globalFilters', i, 'clientCol', v)} placeholder="Client / Patient ID Column..." />
                                  <div>
                                    <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>From Type(s) — optional</label>
                                    <MultiSelectDropdown options={masterUniqueValues[f.conditionCol] || []} selectedValues={f.fromVals || []} onChange={vals => updateFilter('globalFilters', i, 'fromVals', vals)} placeholder="Any from type (or add constant)..." />
                                  </div>
                                  <div>
                                    <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>To Type(s) — optional</label>
                                    <MultiSelectDropdown options={masterUniqueValues[f.conditionCol] || []} selectedValues={f.toVals || []} onChange={vals => updateFilter('globalFilters', i, 'toVals', vals)} placeholder="Any to type (or add constant)..." />
                                  </div>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '9px', color: f.strictFromTo ? 'var(--primary)' : 'var(--text-muted)' }}>
                                    <input type="checkbox" checked={!!f.strictFromTo} onChange={e => updateFilter('globalFilters', i, 'strictFromTo', e.target.checked)} />
                                    Strict date-order (From must occur before To)
                                  </label>
                                  {f.strictFromTo && (
                                    <div>
                                      <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Date Column (for ordering)</label>
                                      <SearchableDropdown options={masterHeaders} value={f.dateCol || ''} onChange={v => updateFilter('globalFilters', i, 'dateCol', v)} placeholder="Select date column..." />
                                    </div>
                                  )}
                                  <span style={{ fontSize: '9px', color: 'var(--text-muted)' }}>Field above = Appt Type column. Leave blank for any change. Use "Add Custom" for constant values.</span>
                                </div>
                              ) : (<>
                              <div style={{ position: 'absolute', top: '-18px', right: '0', display: 'flex', gap: '8px' }}>
                                <button
                                  onClick={() => updateFilter('globalFilters', i, 'isManual', !f.isManual)}
                                  style={{ background: 'none', border: 'none', color: f.isManual ? 'var(--primary)' : 'var(--text-muted)', cursor: 'pointer', fontSize: '9px', display: 'flex', alignItems: 'center', gap: '3px' }}
                                  title={f.isManual ? "Switch to Pick from List" : "Switch to Manual Type"}
                                >
                                  {f.isManual ? <List size={10} /> : <Keyboard size={10} />}
                                  {f.isManual ? 'List Mode' : 'Manual Mode'}
                                </button>
                              </div>

                              {f.operator === 'between' ? (
                                <div style={{ display: 'flex', gap: '4px' }}>
                                  <input placeholder="Min" value={f.conditionVals[0] || ''} onChange={e => updateFilter('globalFilters', i, 'conditionVals', [e.target.value, f.conditionVals[1]])} style={{ padding: '6px', fontSize: '11px', width: '50%' }} />
                                  <input placeholder="Max" value={f.conditionVals[1] || ''} onChange={e => updateFilter('globalFilters', i, 'conditionVals', [f.conditionVals[0], e.target.value])} style={{ padding: '6px', fontSize: '11px', width: '50%' }} />
                                </div>
                              ) : f.operator !== 'unique' && (
                                f.isManual ? (
                                  <input
                                    placeholder="e.g. Value1, Value2"
                                    value={Array.isArray(f.conditionVals) ? f.conditionVals.join(', ') : f.conditionVals || ''}
                                    onChange={e => updateFilter('globalFilters', i, 'conditionVals', e.target.value.split(',').map(s => s.trim()))}
                                    style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }}
                                  />
                                ) : (
                                  <MultiSelectDropdown
                                    options={masterUniqueValues[f.conditionCol] || []}
                                    selectedValues={f.conditionVals || []}
                                    onChange={vals => updateFilter('globalFilters', i, 'conditionVals', vals)}
                                    placeholder="Values..."
                                  />
                                )
                              )}
                              </>)}
                            </div>
                          </div>
                          )}
                        </div>
                      ))}
                      <button onClick={() => addFilter('globalFilters')} className="btn-secondary" style={{ width: '100%', padding: '10px', fontSize: '11px', borderStyle: 'dashed' }}>
                        <Plus size={14} /> Add Pre-Filter Rule
                      </button>
                    </div>
                  )}
                </div>

                {/* ─── OUTPUT FILTERS (AGGREGATED DATA) ─── */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', borderTop: '1px solid var(--border)', paddingTop: '20px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h4 style={{ fontSize: '13px', fontWeight: '700', color: 'var(--secondary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <ListFilter size={16} /> Report Output Filter
                    </h4>
                    <label className="switch-label" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <input type="checkbox" checked={formData.isOutputFilterEnabled} onChange={e => setFormData(p => ({...p, isOutputFilterEnabled: e.target.checked}))} /> Enabled
                    </label>
                  </div>

                  {formData.isOutputFilterEnabled && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {formData.outputFilters.map((f, i) => (
                        <div key={i} className="glass" style={{ padding: '12px', borderRadius: '12px', border: '1px solid var(--border)', position: 'relative' }}>
                          <button onClick={() => removeFilter('outputFilters', i)} style={{ position: 'absolute', top: '8px', right: '8px', background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer' }}><X size={14} /></button>
                          
                          <div className="form-group" style={{ marginBottom: '8px' }}>
                            <select 
                              value={f.conditionCol} 
                              onChange={e => updateFilter('outputFilters', i, 'conditionCol', e.target.value)}
                              style={{ padding: '8px', fontSize: '12px' }}
                            >
                              <option value="">Select Result Column...</option>
                              {formData.pivotColumns.map(c => (
                                <option key={c.id} value={c.displayName || (c.type === 'aggregation' ? `${c.operation.toUpperCase()}(${c.source})` : c.source || 'Untitled')}>
                                  {c.displayName || (c.type === 'aggregation' ? `${c.operation.toUpperCase()}(${c.source})` : c.source || 'Untitled')}
                                </option>
                              ))}
                            </select>
                          </div>
                          
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <select value={f.operator} onChange={e => updateFilter('outputFilters', i, 'operator', e.target.value)} style={{ padding: '6px', fontSize: '11px', flex: 1 }}>
                              <option value="==">In</option>
                              <option value="!=">Not In</option>
                              <option value=">">Greater Than</option>
                              <option value="<">Less Than</option>
                              <option value="between">Between</option>
                            </select>
                            
                            <div style={{ flex: 1.5, position: 'relative' }}>
                              <div style={{ position: 'absolute', top: '-18px', right: '0', display: 'flex', gap: '8px' }}>
                                <button 
                                  onClick={() => updateFilter('outputFilters', i, 'isManual', !f.isManual)}
                                  style={{ background: 'none', border: 'none', color: f.isManual ? 'var(--primary)' : 'var(--text-muted)', cursor: 'pointer', fontSize: '9px', display: 'flex', alignItems: 'center', gap: '3px' }}
                                  title={f.isManual ? "Switch to Pick from List" : "Switch to Manual Type"}
                                >
                                  {f.isManual ? <List size={10} /> : <Keyboard size={10} />}
                                  {f.isManual ? 'List Mode' : 'Manual Mode'}
                                </button>
                              </div>

                              {f.operator === 'between' ? (
                                <div style={{ display: 'flex', gap: '4px' }}>
                                  <input placeholder="Min" value={f.conditionVals[0] || ''} onChange={e => updateFilter('outputFilters', i, 'conditionVals', [e.target.value, f.conditionVals[1]])} style={{ padding: '6px', fontSize: '11px', width: '50%' }} />
                                  <input placeholder="Max" value={f.conditionVals[1] || ''} onChange={e => updateFilter('outputFilters', i, 'conditionVals', [f.conditionVals[0], e.target.value])} style={{ padding: '6px', fontSize: '11px', width: '50%' }} />
                                </div>
                              ) : (
                                f.isManual ? (
                                  <input 
                                    placeholder="Value..." 
                                    value={Array.isArray(f.conditionVals) ? f.conditionVals.join(', ') : f.conditionVals || ''} 
                                    onChange={e => updateFilter('outputFilters', i, 'conditionVals', e.target.value.split(',').map(s => s.trim()))}
                                    style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }}
                                  />
                                ) : (
                                  <MultiSelectDropdown 
                                    options={formData.pivotColumns.map(c => c.displayName || c.source)} 
                                    selectedValues={f.conditionVals || []} 
                                    onChange={vals => updateFilter('outputFilters', i, 'conditionVals', vals)}
                                    placeholder="Values..."
                                  />
                                )
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                      <button onClick={() => addFilter('outputFilters')} className="btn-secondary" style={{ width: '100%', padding: '10px', fontSize: '11px', borderStyle: 'dashed' }}>
                        <Plus size={14} /> Add Result Filter
                      </button>
                    </div>
                  )}
                </div>

              </div>
            )}
          </div>
        </div>

        {/* RIGHT PANEL: DESIGNER AREA */}
        <div className="glass" style={{ display: 'flex', flexDirection: "column", overflow: "hidden" }}>
          <div style={{ flex: 1, padding: "24px 32px 250px 32px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "24px" }}>
             <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                   <TableIcon size={20} color="var(--secondary)" />
                   <h3 style={{ fontSize: '16px', fontWeight: '600' }}>Pivot Structure</h3>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                   <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary)', fontWeight: '700' }}>
                     Show Row Totals:
                     <input
                       type="checkbox"
                       checked={formData.isRowTotalEnabled}
                       onChange={e => setFormData(prev => ({ ...prev, isRowTotalEnabled: e.target.checked }))}
                     />
                   </label>
                   <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary)', fontWeight: '700' }}>
                     Show Grand Totals:
                     <input
                       type="checkbox"
                       checked={formData.isPivotSummaryEnabled}
                       onChange={e => setFormData(prev => ({ ...prev, isPivotSummaryEnabled: e.target.checked }))}
                     />
                   </label>
                   <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--secondary)', fontWeight: '700' }} title="Show every individual record grouped under each row-field value, instead of aggregating into one row per group">
                     Flat List Mode:
                     <input
                       type="checkbox"
                       checked={!!formData.isFlatList}
                       onChange={e => setFormData(prev => ({ ...prev, isFlatList: e.target.checked }))}
                     />
                   </label>
                   <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary)', fontWeight: '700' }} title="Merge identical consecutive values in the property/row-field column in Excel output">
                     Merge Property Column:
                     <input
                       type="checkbox"
                       checked={!!formData.mergePropertyCol}
                       onChange={e => setFormData(prev => ({ ...prev, mergePropertyCol: e.target.checked, mergeByCol: e.target.checked ? prev.mergeByCol : '' }))}
                     />
                   </label>
                   <label className="switch-label" style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary)', fontWeight: '700' }}>
                     Sort Rows:
                     <input
                       type="checkbox"
                       checked={formData.sortConfig?.enabled || false}
                       onChange={e => setFormData(prev => ({ ...prev, sortConfig: { ...(prev.sortConfig || {}), enabled: e.target.checked } }))}
                     />
                   </label>
                </div>
             </div>
             {formData.mergePropertyCol && (
               <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px', padding: '12px 16px', background: 'var(--glass-subtle)', borderRadius: '10px', border: '1px solid var(--border)', marginTop: '8px' }}>
                 <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Deduplicate rows by column</label>
                   <SearchableDropdown
                     options={masterHeaders}
                     value={formData.mergeByCol || ''}
                     onChange={v => setFormData(prev => ({ ...prev, mergeByCol: v }))}
                     placeholder="Select column to deduplicate by (e.g. Patient ID)..."
                   />
                 </div>
                 <div style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: '2px' }}>
                   <p style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: '1.4' }}>Within each group, keep only the first row per unique value (e.g. one row per patient UID)</p>
                 </div>
               </div>
             )}
             {formData.sortConfig?.enabled && (
               <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '12px', padding: '12px 16px', background: 'var(--glass-subtle)', borderRadius: '10px', border: '1px solid var(--border)' }}>
                 <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Sort by Column</label>
                   <SearchableDropdown
                     options={[
                       formData.rowField || '',
                       ...((formData.pivotColumns || []).map(p => p.displayName || p.source || '').filter(Boolean))
                     ].filter(Boolean)}
                     value={formData.sortConfig?.column || ''}
                     onChange={val => setFormData(prev => ({ ...prev, sortConfig: { ...(prev.sortConfig || {}), column: val } }))}
                     placeholder="Select column..."
                   />
                 </div>
                 <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Direction</label>
                   <select
                     value={formData.sortConfig?.direction || 'asc'}
                     onChange={e => setFormData(prev => ({ ...prev, sortConfig: { ...(prev.sortConfig || {}), direction: e.target.value } }))}
                     style={{ padding: '6px', fontSize: '12px', width: '100%' }}
                   >
                     <option value="asc">Ascending</option>
                     <option value="desc">Descending</option>
                   </select>
                 </div>
                 <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>Sort Type</label>
                   <select
                     value={formData.sortConfig?.type || 'auto'}
                     onChange={e => setFormData(prev => ({ ...prev, sortConfig: { ...(prev.sortConfig || {}), type: e.target.value } }))}
                     style={{ padding: '6px', fontSize: '12px', width: '100%' }}
                   >
                     <option value="auto">Auto-detect</option>
                     <option value="alpha">Alphabetical</option>
                     <option value="numeric">Numeric</option>
                   </select>
                 </div>
               </div>
             )}
             
             <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <Database size={12} /> Row Field (Grouping)
                   </label>
                   <SearchableDropdown 
                      options={masterHeaders} 
                      value={formData.rowField} 
                      onChange={(val) => setFormData(prev => ({ ...prev, rowField: val }))}
                      placeholder="Rows..."
                   />
                   {formData.rowField && (
                      <div style={{ marginTop: '8px' }}>
                         <button 
                            onClick={() => setShowRowTransforms(!showRowTransforms)}
                            className="btn-secondary" 
                            style={{ padding: '4px 8px', fontSize: '10px', background: 'transparent', border: 'none', color: 'var(--secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}
                         >
                            <Sparkles size={12} /> {showRowTransforms ? 'Hide' : 'Clean Data'}
                         </button>
                         {showRowTransforms && (
                            <div className="glass" style={{ marginTop: '4px', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                               <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                  <input 
                                     placeholder="Find..." 
                                     value={formData.rowFieldTransforms?.findText} 
                                     onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, findText: e.target.value}}))}
                                     style={{ padding: '6px', fontSize: '11px' }}
                                  />
                                  <input 
                                     placeholder="Replace..." 
                                     value={formData.rowFieldTransforms?.replaceWith} 
                                     onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, replaceWith: e.target.value}}))}
                                     style={{ padding: '6px', fontSize: '11px' }}
                                  />
                               </div>
                               <div style={{ display: 'flex', gap: '10px' }}>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                     <input type="checkbox" checked={formData.rowFieldTransforms?.simplifyDate} onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, simplifyDate: e.target.checked}}))} /> Simplify Date
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                     <input type="checkbox" checked={formData.rowFieldTransforms?.simplifyTime} onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, simplifyTime: e.target.checked}}))} /> Simplify Time
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)', borderLeft: '1px solid var(--border)', paddingLeft: '8px' }}>
                                     <input type="checkbox" checked={formData.rowFieldTransforms?.normalizeMonth} onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, normalizeMonth: e.target.checked}}))} /> Month
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)' }}>
                                     <input type="checkbox" checked={formData.rowFieldTransforms?.normalizeWeek} onChange={e => setFormData(p => ({...p, rowFieldTransforms: {...p.rowFieldTransforms, normalizeWeek: e.target.checked}}))} /> Week (Rel.)
                                  </label>
                               </div>
                            </div>
                         )}
                      </div>
                   )}
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                   <label style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <Layout size={12} /> Column Field (Optional)
                   </label>
                   <SearchableDropdown 
                      options={masterHeaders} 
                      value={formData.colField} 
                      onChange={(val) => setFormData(prev => ({ ...prev, colField: val }))}
                      placeholder="Columns..."
                   />
                   {formData.colField && (
                      <div style={{ marginTop: '8px' }}>
                         <button 
                            onClick={() => setShowColTransforms(!showColTransforms)}
                            className="btn-secondary" 
                            style={{ padding: '4px 8px', fontSize: '10px', background: 'transparent', border: 'none', color: 'var(--secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}
                         >
                            <Sparkles size={12} /> {showColTransforms ? 'Hide' : 'Clean Data'}
                         </button>
                         {showColTransforms && (
                            <div className="glass" style={{ marginTop: '4px', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                               <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                  <input 
                                     placeholder="Find..." 
                                     value={formData.colFieldTransforms?.findText} 
                                     onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, findText: e.target.value}}))}
                                     style={{ padding: '6px', fontSize: '11px' }}
                                  />
                                  <input 
                                     placeholder="Replace..." 
                                     value={formData.colFieldTransforms?.replaceWith} 
                                     onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, replaceWith: e.target.value}}))}
                                     style={{ padding: '6px', fontSize: '11px' }}
                                  />
                               </div>
                               <div style={{ display: 'flex', gap: '10px' }}>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                     <input type="checkbox" checked={formData.colFieldTransforms?.simplifyDate} onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, simplifyDate: e.target.checked}}))} /> Simplify Date
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                     <input type="checkbox" checked={formData.colFieldTransforms?.simplifyTime} onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, simplifyTime: e.target.checked}}))} /> Simplify Time
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)', borderLeft: '1px solid var(--border)', paddingLeft: '8px' }}>
                                     <input type="checkbox" checked={formData.colFieldTransforms?.normalizeMonth} onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, normalizeMonth: e.target.checked}}))} /> Month
                                  </label>
                                  <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)' }}>
                                     <input type="checkbox" checked={formData.colFieldTransforms?.normalizeWeek} onChange={e => setFormData(p => ({...p, colFieldTransforms: {...p.colFieldTransforms, normalizeWeek: e.target.checked}}))} /> Week (Rel.)
                                  </label>
                               </div>
                            </div>
                         )}
                      </div>
                   )}
                </div>
             </div>

              {/* PRIMARY GROUP FIELD - hierarchical merged output */}
              <div style={{ marginTop: '16px', padding: '14px 16px', borderRadius: '12px', border: '1px dashed rgba(99,102,241,0.35)', background: 'rgba(99,102,241,0.04)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                  <Layers size={13} color="var(--primary)" />
                  <label style={{ fontSize: '11px', fontWeight: '700', color: 'var(--primary)', margin: 0 }}>
                    Primary (Merged) Group Field
                    <span style={{ fontWeight: '400', color: 'var(--text-muted)', marginLeft: '6px' }}>� Optional</span>
                  </label>
                </div>
                <SearchableDropdown
                  options={masterHeaders}
                  value={formData.primaryGroupField || ''}
                  onChange={val => setFormData(prev => ({ ...prev, primaryGroupField: val }))}
                  placeholder="e.g. Doctor Name � merges vertically over Row Field rows..."
                />
                {formData.primaryGroupField && (
                  <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: '1.5' }}>
                    Output: <strong style={{ color: 'var(--primary)' }}>{formData.primaryGroupField}</strong> merged, one row per
                  </p>
                )}
              </div>

            
            {/* INTEGRATED COLUMNS SECTION */}
            <div>
               <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '8px', borderBottom: '1px solid var(--border)', position: 'sticky', top: '-24px', zIndex: 10, background: 'var(--glass-bg)', backdropFilter: 'blur(10px)', marginLeft: '-32px', marginRight: '-32px', paddingLeft: '32px', paddingRight: '32px', paddingTop: '24px', marginTop: '-24px' }}>
                  <h4 style={{ fontSize: '14px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--primary)' }}></div>
                    Pivot Output Columns
                  </h4>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    {!formData.pivotColumns.some(c => c.type === 'grouping') && (
                      <button onClick={() => addPivotColumn('grouping')} className="btn-primary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px' }}>
                        <TableIcon size={14} /> Add Grouping
                      </button>
                    )}
                    <button onClick={() => addPivotColumn('property')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px' }}>
                      <Layers size={14} /> Add Property
                    </button>
                    <button onClick={() => addPivotColumn('aggregation')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px' }}>
                      <Plus size={14} /> Add Aggregation
                    </button>
                    <button onClick={() => addPivotColumn('formula')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px' }}>
                      <Calculator size={14} /> Add Formula
                    </button>
                    <button onClick={() => addPivotColumn('last_visit_date')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px' }}>
                      <Calendar size={14} /> Last Visit Date
                    </button>
                    <button onClick={() => addPivotColumn('deviation_change_date')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px', borderColor: '#8b5cf6', color: '#8b5cf6' }}>
                      <Calendar size={14} /> Type Change Date
                    </button>
                    <button onClick={() => addPivotColumn('deviation_prev_type')} className="btn-secondary" style={{ padding: '8px 12px', fontSize: '11px', gap: '6px', borderColor: '#8b5cf6', color: '#8b5cf6' }}>
                      <Layers size={14} /> Prev Appt Type
                    </button>
                  </div>
               </div>

               <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {formData.pivotColumns.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '48px', border: '1px dashed var(--border)', borderRadius: '16px', color: 'var(--text-muted)' }}>
                       <BarChart4 size={32} style={{ marginBottom: '12px', opacity: 0.5 }} />
                       <p>No columns added yet. Choose a column type above to start.</p>
                    </div>
                  ) : (
                    formData.pivotColumns.map((col, idx) => (
                      <div 
                        key={col.id} 
                        className="glass" 
                        style={{ 
                          padding: '20px', 
                          border: '1px solid var(--border)', 
                          borderRadius: '16px', 
                          background: 'rgba(255,255,255,0.02)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '16px'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                           <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                              <div style={{
                                padding: '8px',
                                borderRadius: '8px',
                                background: col.type === 'aggregation' ? 'rgba(99,102,241,0.1)' : col.type === 'property' ? 'rgba(16,185,129,0.1)' : col.type === 'grouping' ? 'rgba(245,158,11,0.15)' : (col.type === 'deviation_change_date' || col.type === 'deviation_prev_type') ? 'rgba(139,92,246,0.12)' : 'rgba(236,72,153,0.1)',
                                color: col.type === 'aggregation' ? 'var(--primary)' : col.type === 'property' ? 'var(--success)' : col.type === 'grouping' ? '#f59e0b' : (col.type === 'deviation_change_date' || col.type === 'deviation_prev_type') ? '#8b5cf6' : '#ec4899'
                              }}>
                                {col.type === 'aggregation' ? <BarChart4 size={16} /> : col.type === 'property' ? <Layers size={16} /> : col.type === 'grouping' ? <TableIcon size={16} /> : (col.type === 'deviation_change_date' || col.type === 'deviation_prev_type') ? <Calendar size={16} /> : <Calculator size={16} />}
                              </div>
                              <span style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                {col.type === 'grouping' ? 'Grouping (Row) Field' : col.type === 'deviation_change_date' ? 'Type Change Date' : col.type === 'deviation_prev_type' ? 'Previous Appt Type' : `${col.type} Column`}
                              </span>
                           </div>
                           <div style={{ display: 'flex', gap: '6px' }}>
                              <button onClick={() => moveColumn(idx, 'up')} disabled={idx === 0} className="btn-link" style={{ padding: '4px' }}><ArrowUp size={16} /></button>
                              <button onClick={() => moveColumn(idx, 'down')} disabled={idx === formData.pivotColumns.length - 1} className="btn-link" style={{ padding: '4px' }}><ArrowDown size={16} /></button>
                              <button onClick={() => removePivotColumn(col.id)} className="btn-link" style={{ color: 'var(--error)', padding: '4px', marginLeft: '8px' }}><Trash2 size={16} /></button>
                           </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: (col.type === 'formula' || col.type === 'deviation_change_date' || col.type === 'deviation_prev_type') ? '1fr' : '1fr 1fr', gap: '16px' }}>
                           {col.type !== 'formula' && col.type !== 'deviation_change_date' && col.type !== 'deviation_prev_type' && (
                             <div className="form-group">
                                <label style={{ fontSize: '11px' }}>{col.type === 'grouping' ? 'Master Column to Group By' : col.type === 'last_visit_date' ? 'Date Column (Visit Date)' : 'Source Master Column'}</label>
                                <SearchableDropdown
                                  options={masterHeaders}
                                  value={col.source}
                                  onChange={val => updatePivotColumn(col.id, 'source', val)}
                                  placeholder="Select column..."
                                />
                             </div>
                           )}

                           {col.type === 'last_visit_date' && (
                             <div className="form-group">
                               <label style={{ fontSize: '11px' }}>Patient / Group By Column</label>
                               <SearchableDropdown options={masterHeaders} value={col.groupByCol || ''} onChange={val => updatePivotColumn(col.id, 'groupByCol', val)} placeholder="Patient ID column..." />
                             </div>
                           )}

                           {(col.type === 'deviation_change_date' || col.type === 'deviation_prev_type') && (
                             <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '14px', background: 'rgba(139,92,246,0.05)', borderRadius: '12px', border: '1px solid rgba(139,92,246,0.2)' }}>
                               <p style={{ fontSize: '11px', color: '#8b5cf6', fontWeight: '700', margin: 0 }}>
                                 {col.type === 'deviation_change_date' ? 'Shows the date when the client first transitioned to the target appointment type.' : 'Shows the appointment type the client had before the transition.'}
                               </p>
                               <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                 <div className="form-group">
                                   <label style={{ fontSize: '11px' }}>Appointment Type Column</label>
                                   <SearchableDropdown options={masterHeaders} value={col.source || ''} onChange={val => updatePivotColumn(col.id, 'source', val)} placeholder="e.g. Appt Type..." />
                                 </div>
                                 <div className="form-group">
                                   <label style={{ fontSize: '11px' }}>Date Column</label>
                                   <SearchableDropdown options={masterHeaders} value={col.dateCol || ''} onChange={val => updatePivotColumn(col.id, 'dateCol', val)} placeholder="Select date column..." />
                                 </div>
                                 <div className="form-group">
                                   <label style={{ fontSize: '11px' }}>Client / Patient ID Column</label>
                                   <SearchableDropdown options={masterHeaders} value={col.clientCol || ''} onChange={val => updatePivotColumn(col.id, 'clientCol', val)} placeholder="Select patient ID column..." />
                                 </div>
                               </div>
                               <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                 <div className="form-group">
                                   <label style={{ fontSize: '11px' }}>From Type(s) (optional)</label>
                                   <MultiSelectDropdown options={masterUniqueValues[col.source] || []} selectedValues={col.fromVals || []} onChange={vals => updatePivotColumn(col.id, 'fromVals', vals)} placeholder="Any from type (or add constant)..." />
                                 </div>
                                 <div className="form-group">
                                   <label style={{ fontSize: '11px' }}>To Type(s) (optional)</label>
                                   <MultiSelectDropdown options={masterUniqueValues[col.source] || []} selectedValues={col.toVals || []} onChange={vals => updatePivotColumn(col.id, 'toVals', vals)} placeholder="Any to type (or add constant)..." />
                                 </div>
                               </div>
                               <p style={{ fontSize: '10px', color: 'var(--text-muted)', margin: 0 }}>Leave From/To blank to detect any type change. Use "Add Custom" to enter constant values. Uses the first qualifying transition sorted by date.</p>
                             </div>
                           )}

                           {col.type === 'aggregation' && (
                             <div className="form-group">
                                <label style={{ fontSize: '11px' }}>Operation</label>
                                <select 
                                  value={col.operation} 
                                  onChange={e => updatePivotColumn(col.id, 'operation', e.target.value)}
                                  style={{ padding: '10px' }}
                                >
                                  <option value="sum">Summation</option>
                                  <option value="count">Count Rows</option>
                                  <option value="avg">Average</option>
                                  <option value="min">Minimum</option>
                                  <option value="max">Maximum</option>
                                  <optgroup label="── Unique Count ──">
                                    <option value="count_unique">Count Unique (by ID column)</option>
                                  </optgroup>
                                  <optgroup label="── Treatment Split ──">
                                    <option value="count_single">Count Single Treatment (no /)</option>
                                    <option value="count_multi">Count Multiple Treatments (has /)</option>
                                  </optgroup>
                                </select>
                                
                                <div style={{ marginTop: '12px', padding: '12px', background: 'rgba(99,102,241,0.05)', borderRadius: '10px', border: '1px solid rgba(99,102,241,0.1)' }}>
                                  <label style={{ fontSize: '11px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--primary)' }}>
                                    <input 
                                      type="checkbox" 
                                      checked={!!col.isUniqueCount} 
                                      onChange={e => updatePivotColumn(col.id, 'isUniqueCount', e.target.checked)} 
                                    />
                                    Unique Patient Count (Deduplicate)
                                  </label>
                                  
                                  {col.isUniqueCount && (
                                    <div style={{ marginTop: '8px' }}>
                                      <label style={{ fontSize: '10px', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                        Deduplicate By Column (e.g. Patient ID)
                                      </label>
                                      <SearchableDropdown
                                        options={masterHeaders}
                                        value={col.dedupColumn || ''}
                                        onChange={val => updatePivotColumn(col.id, 'dedupColumn', val)}
                                        placeholder="Select ID column..."
                                      />
                                      <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
                                        ✦ Session rows for the same ID will be counted as <strong>1</strong> patient.
                                      </p>
                                    </div>
                                  )}
                                </div>

                                {(col.operation === 'count_single' || col.operation === 'count_multi') && !col.isUniqueCount && (
                                  <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
                                    {col.operation === 'count_single'
                                      ? '✦ Counts rows where the selected column has NO "/" — e.g., "Neck pain"'
                                      : '✦ Counts rows where the selected column has "/" — e.g., "Neck pain / Shoulder pain"'}
                                  </p>
                                )}
                             </div>
                           )}

                           {(col.type === 'aggregation' || col.type === 'formula') && (
                             <div className="form-group" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingTop: '20px', gap: '16px' }}>
                                <label className="switch-label" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={col.showTotal !== false}
                                    onChange={e => updatePivotColumn(col.id, 'showTotal', e.target.checked)}
                                  /> Show Total
                                </label>
                                <label className="switch-label" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#ef4444' }}>
                                  <input
                                    type="checkbox"
                                    checked={!!col.hideInReport}
                                    onChange={e => updatePivotColumn(col.id, 'hideInReport', e.target.checked)}
                                  /> Hide in Report
                                </label>
                             </div>
                           )}
                           {(col.type === 'property' || col.type === 'grouping' || col.type === 'last_visit_date') && (
                             <div className="form-group" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingTop: '20px' }}>
                                <label className="switch-label" style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#ef4444' }}>
                                  <input
                                    type="checkbox"
                                    checked={!!col.hideInReport}
                                    onChange={e => updatePivotColumn(col.id, 'hideInReport', e.target.checked)}
                                  /> Hide in Report
                                </label>
                             </div>
                           )}

                           {col.type === 'formula' && (
                             <div className="form-group">
                                <label style={{ fontSize: '11px', marginBottom: '8px', display: 'block' }}>Mathematical Expression</label>
                                <FormulaBuilder 
                                  formula={col.formula}
                                  masterHeaders={masterHeaders}
                                  templateColumns={formData.pivotColumns.slice(0, idx).map(c => c.displayName || (c.type === 'aggregation' ? `${c.operation.toUpperCase()}(${c.source})` : c.source || 'Untitled'))}
                                  onChange={val => updatePivotColumn(col.id, 'formula', val)}
                                />
                             </div>
                           )}
                        </div>

                        <div className="form-group">
                           <label style={{ fontSize: '11px' }}>Display Header Name</label>
                           <input
                              value={col.displayName}
                              onChange={e => updatePivotColumn(col.id, 'displayName', e.target.value)}
                              placeholder={
                                col.type === 'aggregation' ? (col.source ? `${col.operation.toUpperCase()} of ${col.source}` : "Header Name") :
                                col.type === 'property' || col.type === 'grouping' ? (col.source || "Header Name") : "Calculation Name"
                              }
                           />
                        </div>

                        {(col.type === 'aggregation' || col.type === 'formula') && (
                          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', padding: '12px', background: 'rgba(99,102,241,0.04)', borderRadius: '10px', border: '1px solid rgba(99,102,241,0.12)' }}>
                            <div style={{ flex: 1 }}>
                              <p style={{ fontSize: '12px', fontWeight: '600', marginBottom: '2px' }}>Round Numeric Values</p>
                              <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: 0 }}>Round to nearest number (4.5 → 5, 4.4 → 4).</p>
                              {col.roundOff && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                                  <label style={{ fontSize: '11px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Decimal places</label>
                                  <input
                                    type="number"
                                    min="0"
                                    max="10"
                                    value={col.roundDecimals ?? 0}
                                    onChange={e => updatePivotColumn(col.id, 'roundDecimals', Math.max(0, parseInt(e.target.value) || 0))}
                                    style={{ width: '56px', padding: '4px 6px', fontSize: '11px', borderRadius: '6px' }}
                                  />
                                  <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>(0 = integer)</span>
                                </div>
                              )}
                            </div>
                            <div
                              onClick={() => updatePivotColumn(col.id, 'roundOff', !col.roundOff)}
                              style={{
                                width: '40px', height: '22px', borderRadius: '11px', flexShrink: 0,
                                background: col.roundOff ? 'var(--primary)' : 'var(--glass-border)',
                                position: 'relative', cursor: 'pointer', transition: '0.3s', marginTop: '2px'
                              }}
                            >
                              <div style={{
                                width: '16px', height: '16px', borderRadius: '50%', background: 'white',
                                position: 'absolute', top: '3px', left: col.roundOff ? '21px' : '3px',
                                transition: '0.3s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)'
                              }} />
                            </div>
                          </div>
                        )}

                        {col.type !== 'formula' && (
                           <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px', marginTop: '4px' }}>
                              <h5 style={{ fontSize: '10px', color: 'var(--secondary)', fontWeight: '700', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                 <Sparkles size={10} /> Data Cleaning & Transforms
                              </h5>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
                                 <div>
                                    <label style={{ fontSize: '10px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Find Text</label>
                                    <input 
                                       value={col.findText || ''} 
                                       onChange={e => updatePivotColumn(col.id, 'findText', e.target.value)}
                                       placeholder="Find..."
                                       style={{ padding: '6px', fontSize: '11px' }}
                                    />
                                 </div>
                                 <div>
                                    <label style={{ fontSize: '10px', color: 'var(--text-muted)', marginBottom: '4px', display: 'block' }}>Replace With</label>
                                    <input 
                                       value={col.replaceWith || ''} 
                                       onChange={e => updatePivotColumn(col.id, 'replaceWith', e.target.value)}
                                       placeholder="Replace..."
                                       style={{ padding: '6px', fontSize: '11px' }}
                                    />
                                 </div>
                              </div>
                              <div style={{ display: 'flex', gap: '12px' }}>
                                 <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={!!col.simplifyDate} onChange={e => updatePivotColumn(col.id, 'simplifyDate', e.target.checked)} /> Simplify Date
                                 </label>
                                 <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={!!col.simplifyTime} onChange={e => updatePivotColumn(col.id, 'simplifyTime', e.target.checked)} /> Simplify Time
                                 </label>
                                 <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)', borderLeft: '1px solid var(--border)', paddingLeft: '8px' }}>
                                    <input type="checkbox" checked={!!col.normalizeMonth} onChange={e => updatePivotColumn(col.id, 'normalizeMonth', e.target.checked)} /> Month
                                 </label>
                                 <label style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--primary)' }}>
                                    <input type="checkbox" checked={!!col.normalizeWeek} onChange={e => updatePivotColumn(col.id, 'normalizeWeek', e.target.checked)} /> Week (Rel.)
                                 </label>
                              </div>
                           </div>
                        )}

                        {/* ── PER-COLUMN ROW CONDITIONS (Aggregations & Properties) ── */}
                        {(col.type === 'aggregation' || col.type === 'property') && (
                          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', marginTop: '4px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                              <h5 style={{ fontSize: '10px', color: 'var(--warning, #f59e0b)', fontWeight: '700', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <Filter size={11} />
                                Row Conditions
                                {(col.rowFilters?.length > 0) && (
                                  <span style={{ background: 'rgba(245,158,11,0.15)', color: '#f59e0b', borderRadius: '8px', padding: '1px 6px', fontSize: '9px', fontWeight: '800' }}>
                                    {col.rowFilters.length}
                                  </span>
                                )}
                              </h5>
                              <button
                                onClick={() => addColRowFilter(col.id)}
                                className="btn-secondary"
                                style={{ padding: '4px 10px', fontSize: '10px', gap: '4px', border: '1px dashed var(--border)' }}
                              >
                                <Plus size={11} /> Add Condition
                              </button>
                            </div>

                            {(!col.rowFilters || col.rowFilters.length === 0) && (
                              <p style={{ fontSize: '10px', color: 'var(--text-muted)', padding: '8px', background: 'var(--glass-subtle)', borderRadius: '8px' }}>
                                No conditions — all rows are included in this aggregation. Add conditions to filter which rows contribute.
                              </p>
                            )}

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              {(col.rowFilters || []).map((f, fi) => (
                                <div key={fi} style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', background: 'rgba(245,158,11,0.05)', borderRadius: '10px', border: '1px solid rgba(245,158,11,0.2)', position: 'relative', zIndex: (col.rowFilters?.length || 0) - fi }}>

                                  {/* Header: type toggle + remove */}
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                                      {[['simple', 'Simple'], ['expr_compare', 'Expr'], ['time_range', 'Time'], ['repeat_visit', 'Repeat Visit'], ['value_deviation', 'Type Dev.'], ['no_deviation', 'No Dev.']].map(([t, lbl]) => {
                                        const active = t === 'expr_compare' ? f.type === 'expr_compare' : t === 'time_range' ? f.type === 'time_range' : t === 'repeat_visit' ? f.type === 'repeat_visit' : t === 'value_deviation' ? f.type === 'value_deviation' : t === 'no_deviation' ? f.type === 'no_deviation' : (!f.type || f.type === 'simple');
                                        const isVisit = t === 'repeat_visit' || t === 'value_deviation' || t === 'no_deviation';
                                        return <button key={t} onClick={() => updateColRowFilter(col.id, fi, 'type', t)} style={{ padding: '2px 8px', fontSize: '9px', borderRadius: '6px', border: `1px solid ${active ? (isVisit ? '#8b5cf6' : '#f59e0b') : 'var(--border)'}`, background: active ? (isVisit ? 'rgba(139,92,246,0.15)' : 'rgba(245,158,11,0.15)') : 'transparent', color: active ? (isVisit ? '#8b5cf6' : '#f59e0b') : 'var(--text-muted)', cursor: 'pointer', fontWeight: '700' }}>{lbl}</button>;
                                      })}
                                    </div>
                                    <button onClick={() => removeColRowFilter(col.id, fi)} style={{ background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer', padding: '4px' }}><X size={14} /></button>
                                  </div>

                                  {f.type === 'repeat_visit' ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Date Column</label>
                                        <SearchableDropdown options={masterHeaders} value={f.conditionCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'conditionCol', v)} placeholder="Select date column..." />
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Client / Patient ID Column</label>
                                        <SearchableDropdown options={masterHeaders} value={f.clientCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'clientCol', v)} placeholder="Select client column..." />
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Min visits/day:</label>
                                        <input type="number" min="2" value={f.minCount || 2} onChange={e => updateColRowFilter(col.id, fi, 'minCount', parseInt(e.target.value) || 2)} style={{ padding: '6px', fontSize: '11px', width: '70px' }} />
                                      </div>
                                    </div>
                                  ) : (f.type === 'value_deviation' || f.type === 'no_deviation') ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Appointment Type Column</label>
                                        <SearchableDropdown options={masterHeaders} value={f.conditionCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'conditionCol', v)} placeholder="e.g. Appt Type..." />
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Client / Patient ID Column</label>
                                        <SearchableDropdown options={masterHeaders} value={f.clientCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'clientCol', v)} placeholder="Select client column..." />
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>From Type(s) — optional</label>
                                        <MultiSelectDropdown options={masterUniqueValues[f.conditionCol] || []} selectedValues={f.fromVals || []} onChange={vals => updateColRowFilter(col.id, fi, 'fromVals', vals)} placeholder="Any from type (or add constant)..." />
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>To Type(s) — optional</label>
                                        <MultiSelectDropdown options={masterUniqueValues[f.conditionCol] || []} selectedValues={f.toVals || []} onChange={vals => updateColRowFilter(col.id, fi, 'toVals', vals)} placeholder="Any to type (or add constant)..." />
                                      </div>
                                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '9px', color: f.strictFromTo ? 'var(--primary)' : 'var(--text-muted)' }}>
                                        <input type="checkbox" checked={!!f.strictFromTo} onChange={e => updateColRowFilter(col.id, fi, 'strictFromTo', e.target.checked)} />
                                        Strict date-order (From must occur before To)
                                      </label>
                                      {f.strictFromTo && (
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Date Column (for ordering)</label>
                                          <SearchableDropdown options={masterHeaders} value={f.dateCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'dateCol', v)} placeholder="Select date column..." />
                                        </div>
                                      )}
                                      <span style={{ fontSize: '9px', color: 'var(--text-muted)' }}>Leave From/To blank to match any type change. Use "Add Custom" for constant values.</span>
                                    </div>
                                  ) : f.type === 'expr_compare' ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 54px 1fr', gap: '6px', alignItems: 'start' }}>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Column 1</label>
                                          <SearchableDropdown options={masterHeaders} value={f.col1 || ''} onChange={v => updateColRowFilter(col.id, fi, 'col1', v)} placeholder="Select column..." />
                                        </div>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Math</label>
                                          <select value={f.mathOp || '-'} onChange={e => updateColRowFilter(col.id, fi, 'mathOp', e.target.value)} style={{ width: '100%', padding: '8px 2px', fontSize: '14px', textAlign: 'center' }}>
                                            <option value="+">+</option>
                                            <option value="-">−</option>
                                            <option value="*">×</option>
                                            <option value="/">/</option>
                                          </select>
                                        </div>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Column 2</label>
                                          <SearchableDropdown options={masterHeaders} value={f.col2 || ''} onChange={v => updateColRowFilter(col.id, fi, 'col2', v)} placeholder="Select column..." />
                                        </div>
                                      </div>
                                      <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr', gap: '6px', alignItems: 'start' }}>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Comparison</label>
                                          <select value={f.operator || '>='} onChange={e => updateColRowFilter(col.id, fi, 'operator', e.target.value)} style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }}>
                                            <option value=">=">≥ Greater or Equal</option>
                                            <option value=">">{'>'} Greater Than</option>
                                            <option value="<=">≤ Less or Equal</option>
                                            <option value="<">{'<'} Less Than</option>
                                            <option value="==">= Equals</option>
                                            <option value="!=">≠ Not Equal</option>
                                          </select>
                                        </div>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Value</label>
                                          <input type="number" value={(f.conditionVals || [])[0] || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', [e.target.value])} placeholder="e.g. 6" style={{ width: '100%', padding: '8px', fontSize: '11px', boxSizing: 'border-box' }} />
                                        </div>
                                      </div>
                                    </div>
                                  ) : f.type === 'time_range' ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Column</label>
                                        <SearchableDropdown options={masterHeaders} value={f.conditionCol || ''} onChange={v => updateColRowFilter(col.id, fi, 'conditionCol', v)} placeholder="Select time column..." />
                                      </div>
                                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>From</label>
                                          <input type="time" value={f.conditionVals?.[0] || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', [e.target.value, f.conditionVals?.[1] || ''])} style={{ width: '100%', padding: '7px 6px', fontSize: '12px', boxSizing: 'border-box' }} />
                                        </div>
                                        <div>
                                          <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>To</label>
                                          <input type="time" value={f.conditionVals?.[1] || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', [f.conditionVals?.[0] || '', e.target.value])} style={{ width: '100%', padding: '7px 6px', fontSize: '12px', boxSizing: 'border-box' }} />
                                        </div>
                                      </div>
                                    </div>
                                  ) : (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px 1fr', gap: '6px', alignItems: 'start' }}>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Field</label>
                                        <SearchableDropdown options={masterHeaders} value={f.conditionCol} onChange={v => updateColRowFilter(col.id, fi, 'conditionCol', v)} placeholder="Select field..." />
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' }}>Operator</label>
                                        <select value={f.operator} onChange={e => updateColRowFilter(col.id, fi, 'operator', e.target.value)} style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }}>
                                          <option value="==">= Equals</option>
                                          <option value="!=">≠ Not Equal</option>
                                          <option value=">">{'>'} Greater Than</option>
                                          <option value="<">{'<'} Less Than</option>
                                          <option value=">=">≥ Greater or Equal</option>
                                          <option value="<=">≤ Less or Equal</option>
                                          <option value="between">↔ Between (range)</option>
                                          <option value="contains">⊂ Contains</option>
                                        </select>
                                      </div>
                                      <div>
                                        <label style={{ fontSize: '9px', color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '3px' }}>
                                          <span>{f.operator === 'between' ? 'From / To' : 'Value(s)'}</span>
                                          {f.operator !== 'between' && (
                                            <button onClick={() => updateColRowFilter(col.id, fi, 'isManual', !f.isManual)} style={{ background: 'none', border: 'none', color: f.isManual ? 'var(--primary)' : 'var(--text-muted)', cursor: 'pointer', fontSize: '8px', display: 'flex', alignItems: 'center', gap: '2px' }}>
                                              {f.isManual ? <List size={9} /> : <Keyboard size={9} />}
                                              {f.isManual ? 'List' : 'Manual'}
                                            </button>
                                          )}
                                        </label>
                                        {f.operator === 'between' ? (
                                          <div style={{ display: 'flex', gap: '4px' }}>
                                            <input placeholder="From" value={f.conditionVals?.[0] || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', [e.target.value, f.conditionVals?.[1] || ''])} style={{ padding: '8px', fontSize: '11px', width: '50%' }} />
                                            <input placeholder="To" value={f.conditionVals?.[1] || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', [f.conditionVals?.[0] || '', e.target.value])} style={{ padding: '8px', fontSize: '11px', width: '50%' }} />
                                          </div>
                                        ) : f.isManual ? (
                                          <input placeholder="Value(s)..." value={Array.isArray(f.conditionVals) ? f.conditionVals.join(', ') : f.conditionVals || ''} onChange={e => updateColRowFilter(col.id, fi, 'conditionVals', e.target.value.split(',').map(s => s.trim()))} style={{ width: '100%', padding: '10px 8px', fontSize: '11px' }} />
                                        ) : (
                                          <MultiSelectDropdown options={masterUniqueValues[f.conditionCol] || []} selectedValues={f.conditionVals || []} onChange={vals => updateColRowFilter(col.id, fi, 'conditionVals', vals)} placeholder={f.conditionCol ? 'Pick values...' : 'Select field...'} />
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>

                            {/* ── PER-COLUMN VALUE FILTERS (Filter on Source Column itself) ── */}
                            {col.source && (
                              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', marginTop: '12px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                  <h5 style={{ fontSize: '10px', color: 'var(--primary)', fontWeight: '700', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <Calculator size={11} />
                                    Value Filters (on {col.source})
                                    {(col.valueFilters?.length > 0) && (
                                      <span style={{ background: 'rgba(99,102,241,0.15)', color: 'var(--primary)', borderRadius: '8px', padding: '1px 6px', fontSize: '9px', fontWeight: '800' }}>
                                        {col.valueFilters.length}
                                      </span>
                                    )}
                                  </h5>
                                  <button
                                    onClick={() => addColValueFilter(col.id)}
                                    className="btn-secondary"
                                    style={{ padding: '4px 10px', fontSize: '10px', gap: '4px', border: '1px dashed var(--border)' }}
                                  >
                                    <Plus size={11} /> Add Value Filter
                                  </button>
                                </div>

                                {(!col.valueFilters || col.valueFilters.length === 0) && (
                                  <p style={{ fontSize: '10px', color: 'var(--text-muted)', padding: '8px', background: 'var(--glass-subtle)', borderRadius: '8px' }}>
                                    No value filters — all "{col.source}" values are included.
                                  </p>
                                )}

                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                  {(col.valueFilters || []).map((vf, vfi) => (
                                    <div key={vfi} style={{ display: 'grid', gridTemplateColumns: '120px 1fr auto', gap: '6px', alignItems: 'start', padding: '10px', background: 'rgba(99,102,241,0.05)', borderRadius: '10px', border: '1px solid rgba(99,102,241,0.2)' }}>
                                      
                                      {/* Operator */}
                                      <div>
                                        <select
                                          value={vf.operator}
                                          onChange={e => updateColValueFilter(col.id, vfi, 'operator', e.target.value)}
                                          style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }}
                                        >
                                          <option value="==">= Equals</option>
                                          <option value="!=">≠ Not Equal</option>
                                          <option value=">">{'>'} Greater Than</option>
                                          <option value="<">{'<'} Less Than</option>
                                          <option value=">=">≥ Greater or Equal</option>
                                          <option value="<=">≤ Less or Equal</option>
                                          <option value="between">↔ Between (range)</option>
                                          <option value="contains">⊂ Contains</option>
                                        </select>
                                      </div>

                                      {/* Value(s) */}
                                      <div style={{ display: 'flex', gap: '4px' }}>
                                        {vf.operator === 'between' ? (
                                          <>
                                            <input 
                                              placeholder="Min" 
                                              type="text" 
                                              value={vf.value} 
                                              onChange={e => updateColValueFilter(col.id, vfi, 'value', e.target.value)} 
                                              style={{ flex: 1, padding: '8px 6px', fontSize: '11px' }} 
                                            />
                                            <input 
                                              placeholder="Max" 
                                              type="text" 
                                              value={vf.valueTo} 
                                              onChange={e => updateColValueFilter(col.id, vfi, 'valueTo', e.target.value)} 
                                              style={{ flex: 1, padding: '8px 6px', fontSize: '11px' }} 
                                            />
                                          </>
                                        ) : (
                                          <input 
                                            placeholder="Criteria..." 
                                            type="text" 
                                            value={vf.value} 
                                            onChange={e => updateColValueFilter(col.id, vfi, 'value', e.target.value)} 
                                            style={{ width: '100%', padding: '8px 6px', fontSize: '11px' }} 
                                          />
                                        )}
                                      </div>

                                      {/* Actions */}
                                      <button 
                                        onClick={() => removeColValueFilter(col.id, vfi)}
                                        style={{ background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer', padding: '6px' }}
                                      >
                                        <X size={14} />
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
               </div>
           </div>

           {/* CHARTS SECTION */}
           <ChartConfigPanel
             chartConfigs={formData.chartConfigs || []}
             onChange={configs => setFormData(prev => ({ ...prev, chartConfigs: configs }))}
             availableHeaders={(() => {
               const rowLabel = formData.rowField || 'Group';
               const colLabels = (formData.pivotColumns || [])
                 .filter(c => !c.hideInReport && c.type !== 'grouping' &&
                   !(formData.rowField && c.type === 'property' && c.source === formData.rowField))
                 .map(c => c.displayName || c.source || 'Untitled')
                 .filter(Boolean);
               const all = formData.rowField ? [rowLabel, ...colLabels] : colLabels;
               return all.length ? all : masterHeaders;
             })()}
           />

           {/* CONSTANT CHECKS SECTION */}
           <ConstantCheckPanel
             constantChecks={formData.constantChecks || []}
             onChange={checks => setFormData(prev => ({ ...prev, constantChecks: checks }))}
             masterHeaders={masterHeaders}
             showExpected={formData.constantShowExpected || false}
             onShowExpectedChange={v => setFormData(prev => ({ ...prev, constantShowExpected: v }))}
           />

           <DualFileConfig
             formData={formData}
             setFormData={setFormData}
             masterHeaders={masterHeaders}
             setMasterHeaders={setMasterHeaders}
           />

           <CustomFieldsEditor
             customFields={formData.customFields || []}
             onChange={cf => setFormData(prev => ({ ...prev, customFields: cf }))}
             columns={masterHeaders}
           />

          </div>
        </div>
      </div>

      <ModernModal 
        {...modal} 
        onClose={() => setModal(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
