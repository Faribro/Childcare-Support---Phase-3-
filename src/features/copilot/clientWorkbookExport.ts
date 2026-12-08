import { sanitizeCsvCell } from '@/components/supervisor/linelistFilterUtils';
import type { SupervisorBeneficiaryRow } from '@/hooks/useSupervisorData';
import type { CopilotTableBlock } from './copilotTypes';

function crc32Bytes(buf: Uint8Array): number {
  let table = crc32Table;
  if (!table) {
    table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c;
    }
    crc32Table = table;
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}
let crc32Table: Int32Array | null = null;

function createStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const entries: Array<{
    nameBuf: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
    localHeader: Uint8Array;
  }> = [];

  let offset = 0;
  for (const file of files) {
    const nameBuf = encoder.encode(file.name);
    const data = encoder.encode(file.content);
    const crc = crc32Bytes(data);

    const local = new Uint8Array(30 + nameBuf.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    dv.setUint16(8, 0, true); // Store (uncompressed)
    dv.setUint16(10, 0, true);
    dv.setUint16(12, 0, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBuf.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBuf, 30);

    entries.push({ nameBuf, data, crc, offset, localHeader: local });
    offset += local.length + data.length;
  }

  const centralStart = offset;
  const centralParts: Uint8Array[] = [];
  let centralSize = 0;

  for (const e of entries) {
    const cd = new Uint8Array(46 + e.nameBuf.length);
    const dv = new DataView(cd.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, 0, true);
    dv.setUint16(14, 0, true);
    dv.setUint32(16, e.crc, true);
    dv.setUint32(20, e.data.length, true);
    dv.setUint32(24, e.data.length, true);
    dv.setUint16(28, e.nameBuf.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, e.offset, true);
    cd.set(e.nameBuf, 46);
    centralParts.push(cd);
    centralSize += cd.length;
  }

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, centralStart, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const e of entries) {
    out.set(e.localHeader, pos);
    pos += e.localHeader.length;
    out.set(e.data, pos);
    pos += e.data.length;
  }
  for (const cd of centralParts) {
    out.set(cd, pos);
    pos += cd.length;
  }
  out.set(eocd, pos);
  return out;
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSpreadsheetFormula(val: string | number): string {
  const str = String(val ?? '');
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

function colRef(index: number): string {
  let n = index;
  let ref = '';
  while (n >= 0) {
    ref = String.fromCharCode((n % 26) + 65) + ref;
    n = Math.floor(n / 26) - 1;
  }
  return ref;
}

/**
 * Generates an OpenXML .xlsx byte buffer directly in browser or server memory.
 */
export function buildOfflineXlsxBytes(table: CopilotTableBlock): Uint8Array {
  let sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  sheetXml += '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';

  sheetXml += '<row r="1">';
  table.columns.forEach((col, cIdx) => {
    sheetXml += `<c r="${colRef(cIdx)}1" t="inlineStr"><is><t>${escapeXml(sanitizeSpreadsheetFormula(col.label))}</t></is></c>`;
  });
  sheetXml += '</row>';

  table.rows.forEach((row, rIdx) => {
    const rowNum = rIdx + 2;
    sheetXml += `<row r="${rowNum}">`;
    table.columns.forEach((col, cIdx) => {
      const cell = `${colRef(cIdx)}${rowNum}`;
      const rawVal = row[col.key] ?? '';
      if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        sheetXml += `<c r="${cell}"><v>${rawVal}</v></c>`;
      } else {
        sheetXml += `<c r="${cell}" t="inlineStr"><is><t>${escapeXml(sanitizeSpreadsheetFormula(String(rawVal)))}</t></is></c>`;
      }
    });
    sheetXml += '</row>';
  });

  sheetXml += '</sheetData></worksheet>';

  return createStoredZip([
    {
      name: '[Content_Types].xml',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Copilot_Report" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: sheetXml,
    },
  ]);
}

export function buildCsvFromTableOrRows(
  table: CopilotTableBlock | undefined,
  rows: SupervisorBeneficiaryRow[]
): string {
  if (table && table.columns.length > 0 && table.rows.length > 0) {
    const headerLine = table.columns.map((c) => sanitizeCsvCell(c.label)).join(',');
    const bodyLines = table.rows.map((r) =>
      table.columns.map((c) => sanitizeCsvCell(r[c.key] ?? '')).join(',')
    );
    return [headerLine, ...bodyLines].join('\n');
  }

  const headers = [
    'Ref ID',
    'Child Name',
    'State',
    'District',
    'Age',
    'Gender',
    'School Type',
    'Orphan Status',
    'Grant Amount (INR)',
    'Documents Status',
    'Pending Documents',
    'Approval Status',
  ];
  const lines = [
    headers.map(sanitizeCsvCell).join(','),
    ...rows.map((r) =>
      [
        sanitizeCsvCell(r.artNumber),
        sanitizeCsvCell(r.childName),
        sanitizeCsvCell(r.state),
        sanitizeCsvCell(r.district),
        sanitizeCsvCell(r.age ?? ''),
        sanitizeCsvCell(r.gender),
        sanitizeCsvCell(r.schoolType),
        sanitizeCsvCell(r.orphanStatus),
        sanitizeCsvCell(r.grantAmount),
        sanitizeCsvCell(r.documentStatus.isComplete ? 'Complete' : 'Pending'),
        sanitizeCsvCell(r.documentStatus.pendingDocs.join('; ') || 'None'),
        sanitizeCsvCell(r.isApproved ? 'Approved' : r.approvedStatus || 'Pending'),
      ].join(',')
    ),
  ];
  return lines.join('\n');
}

export function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
