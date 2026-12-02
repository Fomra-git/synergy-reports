import React, { useState, useRef, useEffect, useMemo } from 'react';
import { db } from '../firebase/config';
import { collection, query, getDocs, addDoc } from 'firebase/firestore';
import XLSX from '../utils/xlsxSafe';
import { chartConfigToImageBuffer } from '../utils/chartToImage';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';

import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Download,
  FileArchive,
  ArrowRight,
  Search,
  FolderOpen,
  Tag,
  ChevronLeft,
  LayoutGrid,
  AlignLeft
} from 'lucide-react';
import { getSecondaryFiles, mergeMultiFileData } from '../utils/multiFileMerge';
import { getEngagementOptions, buildDoctorEngagementWorkbook } from '../utils/doctorEngagement';
import { getDailyDoctorOptions, buildDoctorDailyWorkbook } from '../utils/doctorDailyEngagement';
import { getDailyPatientOptions, buildDailyPatientMasterWorkbook } from '../utils/dailyPatientMaster';
import { getConsultationOptions, buildConsultationScheduleWorkbook, formatMonthKey } from '../utils/consultationSchedule';
import { createTemplateReports } from '../utils/templateReports';
import {
  readMasterRows as parseMasterRows, cleanFieldName,
  generateScoreboardReport, generateFitnessScoreboardReport,
} from '../utils/scoreboardReports';

export default function GenerateReport() {
  const [templates, setTemplates] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selectedTemplates, setSelectedTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState(0); // 0 = category selection, 1 = upload & generate
  const [selectedCategory, setSelectedCategory] = useState(null); // null = all templates
  const [masterFile, setMasterFile] = useState(null);
  const [secondFiles, setSecondFiles] = useState([]); // extra Excel files (multi-file templates), index-aligned to the template's secondaryFiles
  const [isDragging, setIsDragging] = useState(false);
  const [templateSearchTerm, setTemplateSearchTerm] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState(null);
  const fileInputRef = useRef(null);
  const secondFileRefs = useRef({});
  // Daily Doctor Schedule templates: rows of the uploaded file (for the doctor/date dropdowns) and the user's picks per template
  const [csRows, setCsRows] = useState([]);
  const [csSel, setCsSel] = useState({}); // templateId → { doctor, date }
  const [ddLeaveFiles, setDdLeaveFiles] = useState({}); // Daily Doctor Engagement: templateId → separate leave file

  useEffect(() => {
    const fetchAll = async () => {
      try {
        const [tplSnap, catSnap] = await Promise.all([
          getDocs(query(collection(db, 'templates'))),
          getDocs(query(collection(db, 'reportCategories')))
        ]);
        setTemplates(tplSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        setCategories(catSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (err) {
        console.error('Error fetching data:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchAll();
  }, []);

  const handleCategorySelect = (cat) => {
    setSelectedCategory(cat);
    setSelectedTemplates([]);
    setTemplateSearchTerm('');
    setStep(1);
  };

  const handleBackToCategories = () => {
    setStep(0);
    setSelectedCategory(null);
    setSelectedTemplates([]);
    setTemplateSearchTerm('');
    setMasterFile(null);
    setSecondFiles([]);
    setError(null);
    setStatus('');
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file && (file.type === 'text/csv' || file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) {
      setMasterFile(file);
      setError('');
    } else {
      setError('Please upload a valid Excel or CSV file.');
    }
  };

  const handleSecondFileChange = (idx, e) => {
    const file = e.target.files[0];
    if (file && (file.type === 'text/csv' || file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) {
      setSecondFiles(prev => { const next = [...prev]; next[idx] = file; return next; });
      setError('');
    } else {
      setError('Please upload a valid Excel or CSV file.');
    }
  };

  // The multi-file merge config that applies to a run (first template with extra files wins).
  const dualConfigFor = (tpls) => tpls.find(t => t && getSecondaryFiles(t).length > 0) || null;

  // Read an Excel/CSV file into cleaned row objects (merged-cell fill-down + header cleanup).
  const readMasterRows = async (file) => parseMasterRows(await file.arrayBuffer());

  const toggleTemplateSelection = (id) => {
    setSelectedTemplates(prev =>
      prev.includes(id) ? prev.filter(t => t !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedTemplates.length === filteredTemplates.length && filteredTemplates.length > 0) {
      setSelectedTemplates([]);
    } else {
      setSelectedTemplates(filteredTemplates.map(t => t.id));
    }
  };

  // Filter by selected category then by search term
  const filteredTemplates = templates
    .filter(t => !selectedCategory || (selectedCategory.templateIds || []).includes(t.id))
    .filter(t =>
      t.name.toLowerCase().includes(templateSearchTerm.toLowerCase()) ||
      (t.description || '').toLowerCase().includes(templateSearchTerm.toLowerCase())
    );

  // Load the uploaded file's rows only when a Doctor Schedule template is on screen (needed for the doctor dropdown)
  const hasCsTemplate = filteredTemplates.some(t => t.type === 'consultation_schedule' || t.type === 'doctor_engagement' || t.type === 'daily_patient_master' || t.type === 'doctor_daily_engagement');
  useEffect(() => {
    let cancelled = false;
    setCsSel({});
    if (!masterFile || !hasCsTemplate) { setCsRows([]); return; }
    readMasterRows(masterFile)
      .then(rows => { if (!cancelled) setCsRows(rows); })
      .catch(err => { console.error('Doctor list read failed:', err); if (!cancelled) setCsRows([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterFile, hasCsTemplate]);

  const csOptions = useMemo(() => {
    const out = {};
    templates.filter(t => t.type === 'consultation_schedule').forEach(t => { out[t.id] = getConsultationOptions(csRows, t); });
    return out;
  }, [csRows, templates]);

  const deOptions = useMemo(() => {
    const out = {};
    templates.filter(t => t.type === 'doctor_engagement').forEach(t => { out[t.id] = getEngagementOptions(csRows, t); });
    return out;
  }, [csRows, templates]);

  const ddOptions = useMemo(() => {
    const out = {};
    templates.filter(t => t.type === 'doctor_daily_engagement').forEach(t => { out[t.id] = getDailyDoctorOptions(csRows, t); });
    return out;
  }, [csRows, templates]);

  const dpOptions = useMemo(() => {
    const out = {};
    templates.filter(t => t.type === 'daily_patient_master').forEach(t => { out[t.id] = getDailyPatientOptions(csRows, t); });
    return out;
  }, [csRows, templates]);

  const processFile = async (explicitTemplateId = null) => {
    const isSingle = !!explicitTemplateId;
    const targetTemplates = isSingle 
      ? templates.filter(t => t.id === explicitTemplateId)
      : templates.filter(t => selectedTemplates.includes(t.id));

    if (!masterFile || targetTemplates.length === 0) return;

    // Doctor Schedule templates need a doctor picked from the dropdown
    const csMissing = targetTemplates.find(t => t.type === 'consultation_schedule' && !csSel[t.id]?.doctor);
    if (csMissing) {
      setError(`Please select a doctor for "${csMissing.name}" before generating.`);
      return;
    }

    // Multi-file templates require every additional Excel file
    const dualCfg = dualConfigFor(targetTemplates);
    const secConfigs = dualCfg ? getSecondaryFiles(dualCfg) : [];
    if (dualCfg && secConfigs.some((_, i) => !secondFiles[i])) {
      setError(`This report is built from ${secConfigs.length + 1} Excel files. Please upload all of them.`);
      return;
    }

    setIsGenerating(true);
    setStatus('Reading master file...');

    try {
      const data = await masterFile.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      let masterData = XLSX.utils.sheet_to_json(worksheet, { defval: "" });

      if (worksheet['!merges'] && masterData.length > 0) {
         const headers = Object.keys(masterData[0]);
         worksheet['!merges'].forEach(range => {
            const { s, e } = range;
            for (let c = s.c; c <= e.c; c++) {
               const headerName = headers[c]; 
               if (!headerName) continue;
               const firstDataRowIdx = s.r - 1;
               if (firstDataRowIdx < 0) continue; 
               const sourceRow = masterData[firstDataRowIdx];
               if (!sourceRow) return;
               const val = sourceRow[headerName];
               if (val === undefined || val === null || val === "") return;
               for (let r = s.r; r <= e.r; r++) {
                  const targetRowIdx = r - 1;
                  if (targetRowIdx >= 0 && targetRowIdx < masterData.length) {
                     if (masterData[targetRowIdx][headerName] === "") {
                        masterData[targetRowIdx][headerName] = val;
                     }
                  }
               }
            }
         });
      }
      
      const zip = new JSZip();
      const templateErrors = [];




      if (masterData.length > 0) {
        masterData.forEach(row => {
          Object.keys(row).forEach(key => {
            const cleaned = cleanFieldName(key);
            if (cleaned !== key) {
              row[cleaned] = row[key];
              delete row[key];
            }
          });
        });
      }

      // ── Multi-file: read each additional file and merge per its configured mode ─────
      if (dualCfg && secConfigs.length > 0) {
        const secDataList = [];
        for (let i = 0; i < secConfigs.length; i++) {
          setStatus(`Reading & merging file ${i + 2} of ${secConfigs.length + 1}...`);
          secDataList.push(await readMasterRows(secondFiles[i]));
        }
        masterData = mergeMultiFileData(masterData, secConfigs, secDataList, dualCfg.firstFileLabel);
      }


      // Pivot, Multi-table and Visual Mapping templates (shared with the automation job)
      const tableReports = createTemplateReports({ masterData, templates: targetTemplates, renderChart: chartConfigToImageBuffer });

      for (const template of targetTemplates) {
        try {
          setStatus(`Generating ${template.name || 'Untitled'}...`);
          if (template.type === 'doctor_daily_engagement') {
            const ddPick = csSel[template.id] || {};
            let ddData = masterData;
            if (ddLeaveFiles[template.id]) {
              const leaveRows = await readMasterRows(ddLeaveFiles[template.id]);
              ddData = masterData.concat(leaveRows.map(r => ({ ...r, __unavail: true })));
            }
            const { buffer: ddBuffer, report: ddRep } = await buildDoctorDailyWorkbook(ddData, template, ddPick.month === '__all__' ? '' : ddPick.month);
            if (ddRep.doctors.length === 0) templateErrors.push(`${template.name || 'Daily Doctor Engagement'}: no doctors found. Check the column mapping and filters in the template.`);
            const ddFileName = `${String(template.name || 'DailyDoctorEngagement').replace(/[^a-zA-Z0-9]/g, '_')}_${ddPick.month && ddPick.month !== '__all__' ? ddPick.month : new Date().toISOString().slice(0, 10)}.xlsx`;
            const ddMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([ddBuffer], { type: ddMime }), ddFileName);
            else zip.file(ddFileName, ddBuffer);
            continue;
          }
          if (template.type === 'daily_patient_master') {
            const dpPick = csSel[template.id] || {};
            const { buffer: dpBuffer, report: dpRep } = await buildDailyPatientMasterWorkbook(masterData, template, dpPick.date === '__all__' ? '' : dpPick.date);
            if (dpRep.days.length === 0) {
              templateErrors.push(`${template.name || 'Daily Patient Master'}: no appointments found. Check the column mapping and filters in the template.`);
            }
            const dpSafe = (v) => String(v || '').replace(/[^a-zA-Z0-9]/g, '_');
            const dpFileName = `${dpSafe(template.name || 'DailyPatientMaster')}_${dpPick.date && dpPick.date !== '__all__' ? dpPick.date : new Date().toISOString().slice(0, 10)}.xlsx`;
            const dpMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([dpBuffer], { type: dpMime }), dpFileName);
            else zip.file(dpFileName, dpBuffer);
            continue;
          }
          if (template.type === 'doctor_engagement') {
            const dePick = csSel[template.id] || {};
            const { buffer: deBuffer, report: deRep } = await buildDoctorEngagementWorkbook(masterData, template, dePick.month === '__all__' ? '' : dePick.month);
            if (deRep.doctors.length === 0) {
              templateErrors.push(`${template.name || 'Doctor Engagement'}: no appointments found${deRep.months.length === 1 ? ' in ' + formatMonthKey(deRep.months[0]) : ''}. Check the column mapping and filters in the template.`);
            }
            const deSafe = (v) => String(v || '').replace(/[^a-zA-Z0-9]/g, '_');
            const deFileName = `${deSafe(template.name || 'DoctorEngagement')}_${deRep.usedMonth || new Date().toISOString().slice(0, 7)}.xlsx`;
            const deMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([deBuffer], { type: deMime }), deFileName);
            else zip.file(deFileName, deBuffer);
            continue;
          }
          if (template.type === 'consultation_schedule') {
            const csPick = csSel[template.id] || {};
            const { buffer: csBuffer, schedule: csSched } = await buildConsultationScheduleWorkbook(masterData, template, csPick.doctor, csPick.month);
            if (csSched.matched === 0) {
              templateErrors.push(`${template.name || 'Doctor Schedule'}: no appointments found for ${csPick.doctor}${csSched.usedMonth ? ' in ' + formatMonthKey(csSched.usedMonth) : ''}. Check the column mapping and keywords in the template.`);
            }
            const csSafe = (v) => String(v || '').replace(/[^a-zA-Z0-9]/g, '_');
            const csFileName = `${csSafe(template.name || 'DoctorSchedule')}_${csSafe(csPick.doctor)}_${csSched.usedMonth || new Date().toISOString().slice(0, 7)}.xlsx`;
            const csMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([csBuffer], { type: csMime }), csFileName);
            else zip.file(csFileName, csBuffer);
            continue;
          }
          if (template.type === 'fitness_scoreboard') {
            const fsBuffer   = await generateFitnessScoreboardReport(masterData, template);
            const fsFileName = `${(template.name || 'FitnessScoreboard').replace(/[^a-zA-Z0-9]/g, '_')}_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.xlsx`;
            const excelMime  = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([fsBuffer], { type: excelMime }), fsFileName);
            else zip.file(fsFileName, fsBuffer);
            continue;
          }
          if (template.type === 'scoreboard') {
            const sbBuffer = await generateScoreboardReport(masterData, template);
            const sbFileName = `${(template.name || 'ScoreBoard').replace(/[^a-zA-Z0-9]/g, '_')}_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.xlsx`;
            const excelMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (isSingle) saveAs(new Blob([sbBuffer], { type: excelMimeType }), sbFileName);
            else zip.file(sbFileName, sbBuffer);
            continue;
          }

          const { buffer: tableBuffer, fileName } = await tableReports.generate(template);
          const excelMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          if (isSingle) saveAs(new Blob([tableBuffer], { type: excelMimeType }), fileName);
          else zip.file(fileName, tableBuffer);
        } catch (te) { templateErrors.push(`${template.name}: ${te.message}`); }
      }

      if (!isSingle && Object.keys(zip.files).length > 0) saveAs(await zip.generateAsync({ type: 'blob' }), `Reports_${Date.now()}.zip`);

      const successCount = targetTemplates.length - templateErrors.length;
      if (successCount > 0) {
        try {
          await addDoc(collection(db, 'reportLogs'), {
            timestamp: new Date().toISOString(),
            templateCount: successCount,
            templateNames: targetTemplates.slice(0, successCount).map(t => t.name || 'Untitled'),
            isBatch: !isSingle,
          });
        } catch (_) {}
      }

      if (templateErrors.length > 0) {
        setError(`Processing completed with ${templateErrors.length} errors:\n${templateErrors.join('\n')}`);
        setStatus('Completed with errors');
      } else {
        setStatus('Completed!');
      }
    } catch (err) { setError(`Generation failed: ${err.message}`); } finally { setIsGenerating(false); }
  };



  // ── Step 0: Category Selection ──────────────────────────────────────────────
  if (step === 0) {
    return (
      <div className="generate-report">
        <header className="page-header">
          <h1 className="page-title">Generate Reports</h1>
          <p className="page-description">Select a report category to get started.</p>
        </header>

        {loading ? (
          <div style={{ textAlign: 'center', padding: '80px', color: 'var(--text-muted)' }}>
            <Loader2 size={32} className="spinner" style={{ margin: '0 auto 16px', display: 'block' }} />
            Loading categories...
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '20px' }}>
            {/* All Templates card */}
            <div
              onClick={() => handleCategorySelect(null)}
              className="glass"
              style={{ padding: '32px', cursor: 'pointer', borderRadius: '20px', transition: 'transform 0.15s, box-shadow 0.15s', border: '1px solid var(--border)' }}
              onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 8px 24px rgba(99,102,241,0.15)'; }}
              onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none'; }}
            >
              <div style={{ width: '52px', height: '52px', borderRadius: '16px', background: 'linear-gradient(135deg, var(--primary), var(--secondary))', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '16px' }}>
                <LayoutGrid size={26} color="white" />
              </div>
              <h3 style={{ fontSize: '17px', fontWeight: '700', marginBottom: '8px' }}>All Templates</h3>
              <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '16px' }}>Access every available report template.</p>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: '12px', background: 'var(--glass-bg)', border: '1px solid var(--border)', padding: '3px 10px', borderRadius: '8px', color: 'var(--text-muted)' }}>
                  {templates.length} templates
                </span>
                <ArrowRight size={16} color="var(--primary)" />
              </div>
            </div>

            {/* Category cards */}
            {categories.map(cat => {
              const count = (cat.templateIds || []).length;
              return (
                <div
                  key={cat.id}
                  onClick={() => handleCategorySelect(cat)}
                  className="glass"
                  style={{ padding: '32px', cursor: 'pointer', borderRadius: '20px', transition: 'transform 0.15s, box-shadow 0.15s', border: '1px solid var(--border)' }}
                  onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 8px 24px rgba(99,102,241,0.15)'; }}
                  onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none'; }}
                >
                  <div style={{ width: '52px', height: '52px', borderRadius: '16px', background: 'rgba(99, 102, 241, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '16px' }}>
                    <Tag size={26} color="var(--primary)" />
                  </div>
                  <h3 style={{ fontSize: '17px', fontWeight: '700', marginBottom: '6px' }}>{cat.name}</h3>
                  {cat.description && (
                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '12px', lineHeight: '1.5' }}>{cat.description}</p>
                  )}
                  {cat.masterExcelFormatNotes && (
                    <div style={{ background: 'var(--glass-subtle)', borderRadius: '10px', padding: '10px 12px', fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.5', marginBottom: '12px', maxHeight: '72px', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>
                      <AlignLeft size={11} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-top' }} />
                      {cat.masterExcelFormatNotes}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto' }}>
                    <span style={{ fontSize: '12px', background: 'var(--glass-bg)', border: '1px solid var(--border)', padding: '3px 10px', borderRadius: '8px', color: 'var(--text-muted)' }}>
                      {count} template{count !== 1 ? 's' : ''}
                    </span>
                    <ArrowRight size={16} color="var(--primary)" />
                  </div>
                </div>
              );
            })}

            {categories.length === 0 && templates.length > 0 && (
              <div className="glass" style={{ gridColumn: '1/-1', padding: '40px', textAlign: 'center', color: 'var(--text-muted)', borderRadius: '20px' }}>
                <FolderOpen size={32} style={{ display: 'block', margin: '0 auto 12px', opacity: 0.4 }} />
                <p>No categories created yet. <strong>Click "All Templates"</strong> to continue, or ask an admin to set up categories.</p>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="generate-report">
      <header className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
            <button
              onClick={handleBackToCategories}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: '13px', padding: '4px 0', fontFamily: 'inherit' }}
            >
              <ChevronLeft size={16} /> Back to Categories
            </button>
          </div>
          <h1 className="page-title">
            {selectedCategory ? selectedCategory.name : 'All Templates'}
          </h1>
          <p className="page-description">
            {selectedCategory?.description || 'Process your master data through multiple templates simultaneously.'}
          </p>
        </div>
        {selectedCategory && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.2)', borderRadius: '12px', padding: '8px 14px' }}>
            <Tag size={16} color="var(--primary)" />
            <span style={{ fontSize: '13px', color: 'var(--primary)', fontWeight: '600' }}>{selectedCategory.name}</span>
          </div>
        )}
      </header>

      {/* Master Excel Format Notes banner */}
      {selectedCategory?.masterExcelFormatNotes && (
        <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '16px', padding: '16px 20px', marginBottom: '24px', display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
          <AlignLeft size={18} color="var(--warning)" style={{ flexShrink: 0, marginTop: '1px' }} />
          <div>
            <p style={{ fontSize: '12px', fontWeight: '700', color: 'var(--warning)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px' }}>Master Excel Format Notes</p>
            <p style={{ fontSize: '13px', color: 'var(--text-main)', lineHeight: '1.6', whiteSpace: 'pre-wrap' }}>{selectedCategory.masterExcelFormatNotes}</p>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(400px, 1fr) 320px', gap: '32px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
          {/* 1. Upload Section (Expert Design) */}
          <div className="glass" style={{ padding: '32px' }}>
             <h3 style={{ fontSize: '18px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '10px' }}>
               <span style={{ width: '28px', height: '28px', borderRadius: '50%', background: 'var(--primary)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px' }}>1</span>
               Upload Master File
             </h3>
             <div 
               className={`upload-zone ${isDragging ? 'dragging' : ''} ${masterFile ? 'has-file' : ''}`}
               onClick={() => fileInputRef.current.click()}
               onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
               onDragLeave={() => setIsDragging(false)}
               onDrop={(e) => { e.preventDefault(); setIsDragging(false); const file = e.dataTransfer.files[0]; if (file) handleFileChange({ target: { files: [file] } }); }}
               style={{ padding: masterFile ? '40px' : '60px', border: '2px dashed var(--border)', borderRadius: '24px', textAlign: 'center', cursor: 'pointer', transition: '0.3s' }}
             >
                <input type="file" ref={fileInputRef} onChange={handleFileChange} style={{ display: 'none' }} accept=".xlsx, .xls, .csv" />
                {masterFile ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '20px', textAlign: 'left' }}>
                    <div className="login-logo-icon" style={{ width: '56px', height: '56px', background: 'rgba(16, 185, 129, 0.1)', color: 'var(--success)' }}><FileSpreadsheet size={28} /></div>
                    <div style={{ flex: 1 }}><p style={{ fontWeight: '600', fontSize: '16px' }}>{masterFile.name}</p><p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Ready to process</p></div>
                    <CheckCircle2 color="var(--success)" size={24} />
                  </div>
                ) : (
                  <>
                    <div className="upload-icon"><Upload size={32} /></div>
                    <p style={{ fontWeight: '600', fontSize: '16px' }}>Click or drag Excel/CSV file here</p>
                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '8px' }}>Security Note: Your data never leaves your browser.</p>
                  </>
                )}
             </div>

             {/* Additional file uploads — one slot per extra file the template combines */}
             {(() => {
               const activeDualCfg = dualConfigFor(filteredTemplates);
               const activeSecConfigs = activeDualCfg ? getSecondaryFiles(activeDualCfg) : [];
               if (activeSecConfigs.length === 0) return null;
               return (
                 <div style={{ marginTop: '20px' }}>
                   <p style={{ fontSize: '13px', fontWeight: '700', color: 'var(--primary)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                     <FileSpreadsheet size={15} /> Additional Files (required — {activeSecConfigs.length + 1} files total)
                   </p>
                   <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                     {activeSecConfigs.map((cfg, i) => {
                       const uploaded = secondFiles[i];
                       return (
                         <div
                           key={cfg.id}
                           className={`upload-zone ${uploaded ? 'has-file' : ''}`}
                           onClick={() => secondFileRefs.current[i]?.click()}
                           onDragOver={(e) => { e.preventDefault(); }}
                           onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) handleSecondFileChange(i, { target: { files: [file] } }); }}
                           style={{ padding: uploaded ? '20px' : '28px', border: '2px dashed var(--border)', borderRadius: '20px', textAlign: 'center', cursor: 'pointer', transition: '0.3s' }}
                         >
                           <input type="file" ref={el => { secondFileRefs.current[i] = el; }} onChange={(e) => handleSecondFileChange(i, e)} style={{ display: 'none' }} accept=".xlsx, .xls, .csv" />
                           {uploaded ? (
                             <div style={{ display: 'flex', alignItems: 'center', gap: '20px', textAlign: 'left' }}>
                               <div className="login-logo-icon" style={{ width: '44px', height: '44px', background: 'rgba(16, 185, 129, 0.1)', color: 'var(--success)' }}><FileSpreadsheet size={22} /></div>
                               <div style={{ flex: 1 }}><p style={{ fontWeight: '600', fontSize: '14px' }}>{uploaded.name}</p><p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{cfg.label || `File ${i + 2}`} · ready to merge</p></div>
                               <CheckCircle2 color="var(--success)" size={20} />
                             </div>
                           ) : (
                             <>
                               <div className="upload-icon"><Upload size={22} /></div>
                               <p style={{ fontWeight: '600', fontSize: '14px' }}>Upload {cfg.label || `File ${i + 2}`}</p>
                               <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Click or drag this Excel/CSV file.</p>
                             </>
                           )}
                         </div>
                       );
                     })}
                   </div>
                 </div>
               );
             })()}

             {error && <div className="alert-error" style={{ marginTop: '20px' }}>{error}</div>}
          </div>

          {/* 2. Template Selection Section (Expert Design) */}
          <div className="glass" style={{ padding: '32px' }}>
             <h3 style={{ fontSize: '18px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '10px' }}>
               <span style={{ width: '28px', height: '28px', borderRadius: '50%', background: 'var(--primary)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px' }}>2</span>
               Select Output Templates
             </h3>
             
             {/* Search box (Expert Design) */}
             <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 16px', background: 'var(--glass-subtle)', borderRadius: '12px', border: '1px solid var(--border)', marginBottom: '16px' }}>
                <Search size={16} color="var(--text-muted)" />
                <input type="text" placeholder="Search templates..." value={templateSearchTerm} onChange={e => setTemplateSearchTerm(e.target.value)} style={{ background: 'none', border: 'none', color: 'var(--text-main)', fontSize: '14px', flex: 1, outline: 'none' }} />
             </div>

             {/* Select All (Expert Design) */}
             <div onClick={handleSelectAll} style={{ display: 'flex', alignItems: 'center', gap: '16px', padding: '12px 16px', cursor: 'pointer', borderBottom: '1px solid var(--border)', marginBottom: '12px' }}>
                <div style={{ width: '24px', height: '24px', borderRadius: '6px', background: (selectedTemplates.length === filteredTemplates.length && filteredTemplates.length > 0) ? 'var(--primary)' : 'var(--glass-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--border)' }}>
                    {(selectedTemplates.length === filteredTemplates.length && filteredTemplates.length > 0) && <CheckCircle2 size={16} color="white" />}
                </div>
                <span style={{ fontSize: '14px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Select All Templates</span>
                <div style={{ marginLeft: 'auto', fontSize: '12px', color: 'var(--text-muted)', background: 'var(--glass-bg)', padding: '2px 8px', borderRadius: '10px' }}>{selectedTemplates.length} / {filteredTemplates.length} Selected</div>
             </div>

             <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
               {filteredTemplates.map(template => (
                 <div 
                   key={template.id} 
                   onClick={() => toggleTemplateSelection(template.id)}
                   style={{ display: 'flex', alignItems: 'center', gap: '16px', padding: '16px', borderRadius: '16px', background: selectedTemplates.includes(template.id) ? 'rgba(99, 102, 241, 0.1)' : 'var(--glass-subtle)', border: '1px solid', borderColor: selectedTemplates.includes(template.id) ? 'var(--primary)' : 'transparent', cursor: 'pointer', transition: 'all 0.2s' }}
                 >
                    <div style={{ width: '20px', height: '20px', borderRadius: '6px', border: '2px solid', borderColor: selectedTemplates.includes(template.id) ? 'var(--primary)' : 'var(--border)', background: selectedTemplates.includes(template.id) ? 'var(--primary)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white' }}>
                      {selectedTemplates.includes(template.id) && <CheckCircle2 size={14} />}
                    </div>
                    <div style={{ flex: 1 }}>
                       <p style={{ fontWeight: '600' }}>{template.name}</p>
                       <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                         {template.type === 'doctor_daily_engagement'
                           ? 'Daily doctor engagement, doctor wise (engagement, unavailable slots, leave days)'
                           : template.type === 'daily_patient_master'
                           ? 'Daily patient master (patients x hourly slots, one sheet per day)'
                           : template.type === 'doctor_engagement'
                           ? 'Daily doctor engagement (one table per doctor, Sundays excluded)'
                           : template.type === 'consultation_schedule'
                           ? 'Monthly doctor schedule (dates x time slots)'
                           : template.type === 'pivot' 
                           ? `${(template.pivotColumns?.length || template.valueFields?.length || 0)} Pivot Columns` 
                           : `${(template.mappings?.length || 0)} Column Mappings`
                         }
                       </p>
                       {template.type === 'doctor_daily_engagement' && (() => {
                         const opts = ddOptions[template.id] || { doctorCount: 0, months: [] };
                         const pick = csSel[template.id] || {};
                         return (
                           <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '10px' }}>
                             <select value={pick.month || ''} onChange={e => setCsSel(prev => ({ ...prev, [template.id]: { ...(prev[template.id] || {}), month: e.target.value } }))} disabled={!masterFile || opts.months.length === 0} style={{ minWidth: '180px', padding: '8px 10px' }}>
                               <option value="">{!masterFile ? 'Upload a file to choose a month' : 'All dates in file'}</option>
                               {opts.months.map(m => <option key={m} value={m}>{formatMonthKey(m)}</option>)}
                             </select>
                             {masterFile && <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{opts.doctorCount} doctor(s) found - all included</span>}
                             <label className="btn-secondary" style={{ padding: '8px 12px', fontSize: '12px', cursor: 'pointer' }}>
                               {ddLeaveFiles[template.id] ? `Leave file: ${ddLeaveFiles[template.id].name}` : 'Add leave file (optional)'}
                               <input type="file" accept=".xlsx, .xls, .csv" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setDdLeaveFiles(prev => ({ ...prev, [template.id]: f })); }} />
                             </label>
                             {ddLeaveFiles[template.id] && <button type="button" className="btn-link" onClick={() => setDdLeaveFiles(prev => ({ ...prev, [template.id]: null }))} style={{ fontSize: '12px', color: 'var(--error)' }}>Remove</button>}
                           </div>
                         );
                       })()}
                       {template.type === 'daily_patient_master' && (() => {
                         const opts = dpOptions[template.id] || { dates: [], patientCount: 0 };
                         const pick = csSel[template.id] || {};
                         return (
                           <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '10px' }}>
                             <select value={pick.date || ''} onChange={e => setCsSel(prev => ({ ...prev, [template.id]: { ...(prev[template.id] || {}), date: e.target.value } }))} disabled={!masterFile || opts.dates.length === 0} style={{ minWidth: '200px', padding: '8px 10px' }}>
                               <option value="">{!masterFile ? 'Upload a file to choose a date' : 'All dates (one sheet per day)'}</option>
                               {opts.dates.map(d => <option key={d} value={d}>{d.slice(8, 10)}/{d.slice(5, 7)}/{d.slice(0, 4)}</option>)}
                             </select>
                             {masterFile && <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{opts.dates.length} day(s), {opts.patientCount} patient(s) found</span>}
                           </div>
                         );
                       })()}
                       {template.type === 'doctor_engagement' && (() => {
                         const opts = deOptions[template.id] || { doctorCount: 0, months: [] };
                         const pick = csSel[template.id] || {};
                         return (
                           <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '10px' }}>
                             <select value={pick.month || ''} onChange={e => setCsSel(prev => ({ ...prev, [template.id]: { ...(prev[template.id] || {}), month: e.target.value } }))} disabled={!masterFile || opts.months.length === 0} style={{ minWidth: '160px', padding: '8px 10px' }}>
                               <option value="">{!masterFile ? 'Upload a file to choose a month' : 'One sheet per month (all months)'}</option>
                               {opts.months.length > 1 && <option value="__all__">Make for all months (combined report)</option>}
                               {opts.months.map(m => <option key={m} value={m}>{formatMonthKey(m)}</option>)}
                             </select>
                             {masterFile && <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{opts.doctorCount} doctor(s) found - all included</span>}
                           </div>
                         );
                       })()}
                       {template.type === 'consultation_schedule' && (() => {
                         const opts = csOptions[template.id] || { doctors: [], dates: [] };
                         const pick = csSel[template.id] || {};
                         const setPick = (patch) => setCsSel(prev => ({ ...prev, [template.id]: { ...(prev[template.id] || {}), ...patch } }));
                         return (
                           <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '10px' }}>
                             <select value={pick.doctor || ''} onChange={e => { setPick({ doctor: e.target.value }); setError(null); }} disabled={!masterFile} style={{ minWidth: '220px', padding: '8px 10px' }}>
                               <option value="">{!masterFile ? 'Upload a file to choose a doctor' : (opts.doctors.length ? 'Select doctor *' : 'No doctors found in file')}</option>
                               {opts.doctors.map(d => <option key={d} value={d}>{d}</option>)}
                             </select>
                             <select value={pick.month || ''} onChange={e => setPick({ month: e.target.value })} disabled={!masterFile || opts.months.length === 0} style={{ minWidth: '160px', padding: '8px 10px' }}>
                               <option value="">Latest month in file</option>
                               {opts.months.map(m => <option key={m} value={m}>{formatMonthKey(m)}</option>)}
                             </select>
                           </div>
                         );
                       })()}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                      {masterFile && (
                        <button className="btn-link" onClick={(e) => { e.stopPropagation(); processFile(template.id); }} disabled={isGenerating} style={{ color: 'var(--primary)', padding: '8px' }}><Download size={18} /></button>
                      )}
                      <ArrowRight size={16} color="var(--text-muted)" />
                    </div>
                 </div>
               ))}
             </div>
          </div>
        </div>

        {/* Action Sidebar (Expert Design) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
           <div className="glass" style={{ padding: '32px', textAlign: 'center' }}>
              <div style={{ width: '80px', height: '80px', borderRadius: '24px', background: 'linear-gradient(135deg, var(--primary), var(--secondary))', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px', boxShadow: '0 8px 16px rgba(99, 102, 241, 0.2)' }}><FileArchive size={40} /></div>
              <h4 style={{ fontSize: '18px', fontWeight: '700', marginBottom: '8px' }}>Execution Hub</h4>
              <p style={{ color: 'var(--text-muted)', fontSize: '13px', marginBottom: '32px' }}>Ready to generate {selectedTemplates.length} reports in a single ZIP file.</p>
              <button 
                className="btn-primary btn-full" 
                disabled={!masterFile || selectedTemplates.length === 0 || isGenerating} 
                onClick={() => processFile(null)} 
                style={{ height: '56px', fontSize: '16px' }}
              >
                {isGenerating ? <><Loader2 className="spinner" size={20} /> Processing...</> : <><Download size={20} /> Generate & Save ZIP</>}
              </button>
              {status && <p style={{ marginTop: '16px', fontSize: '14px', color: 'var(--primary)', fontWeight: '500' }}>{status}</p>}
           </div>

           <div className="glass" style={{ padding: '24px' }}>
              <h5 style={{ fontSize: '14px', fontWeight: '700', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}><AlertCircle size={16} color="var(--warning)" /> Security Standards</h5>
              <ul style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: '10px', paddingLeft: '16px' }}>
                 <li>Data stays 100% local in your browser.</li>
                 <li>Encryption-in-transit for Firestore templates.</li>
                 <li>Zero server-side data persistence.</li>
              </ul>
           </div>
        </div>
      </div>
    </div>
  );
}
