import XLSX from './xlsxSafe';

// Reads the first sheet of every given file and returns the union of the column headers and the distinct values
// of each column (max 500 per column), so designers can detect columns from several uploaded files at once.
export async function readSampleFiles(files) {
  const headers = [];
  const seen = new Set();
  const vals = {};
  for (const file of files) {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    if (!json.length) continue;
    const hs = json[0].map(h => (h === undefined || h === null ? '' : String(h)));
    hs.forEach((h, idx) => {
      if (!h) return;
      if (!seen.has(h)) { seen.add(h); headers.push(h); vals[h] = new Set(); }
      for (let r = 1; r < json.length; r++) {
        const v = json[r][idx];
        if (v !== undefined && v !== null && v !== '' && vals[h].size < 500) vals[h].add(String(v).trim());
      }
    });
  }
  const colVals = {};
  headers.forEach(h => { colVals[h] = [...vals[h]].sort((a, b) => a.localeCompare(b)); });
  return { headers, colVals };
}
