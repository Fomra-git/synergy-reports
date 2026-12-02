// Spreadsheet reader used by the whole app.
//
// - Writing / styling / utils: unchanged, still xlsx-js-style (so every generated report looks exactly the same).
// - Reading real Excel files (.xlsx = zip "PK", .xls = OLE2 "D0 CF 11 E0"): done by the patched SheetJS 0.20.x, which
//   fixes the prototype-pollution and ReDoS vulnerabilities of the old 0.18 code that xlsx-js-style is built on.
//   (Verified to give identical rows/values to the old reader for xlsx and xls files.)
// - CSV / text files keep using the previous reader, so number/time parsing of CSV uploads does not change.
import XLSXStyle from 'xlsx-js-style';
import * as XLSXPatched from 'xlsx';

function isBinaryExcel(data) {
  let b;
  if (data instanceof ArrayBuffer) b = new Uint8Array(data, 0, Math.min(8, data.byteLength));
  else if (ArrayBuffer.isView(data)) b = new Uint8Array(data.buffer, data.byteOffset, Math.min(8, data.byteLength));
  else return false;
  const zip = b[0] === 0x50 && b[1] === 0x4b;
  const ole = b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
  return zip || ole;
}

const XLSX = {
  ...XLSXStyle,
  read(data, opts) {
    return isBinaryExcel(data) ? XLSXPatched.read(data, opts) : XLSXStyle.read(data, opts);
  },
};

export default XLSX;
