import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';

function toRealmUint8Array(buf: Uint8Array | Buffer): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  const raw = buf as unknown as ArrayLike<number>;
  const copy = new Uint8Array(raw.length);
  copy.set(raw);
  return copy;
}

function decodeHexUtf16(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length === 0) return '';
  // UTF-16BE pairs (handle surrogate pairs cleanly)
  const units: number[] = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    units.push(parseInt(clean.slice(i, i + 4), 16));
  }
  if (units.length === 0 && clean.length >= 2) {
    return String.fromCharCode(parseInt(clean, 16));
  }
  return String.fromCharCode(...units);
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();

  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfCharRe.exec(cmapText)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      map.set(parseInt(pm[1], 16), decodeHexUtf16(pm[2]));
    }
  }

  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfRangeRe.exec(cmapText)) !== null) {
    const lines = m[1].trim().split(/\r?\n/);
    for (const line of lines) {
      const arrMatch = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*)\]/.exec(line);
      if (arrMatch) {
        const start = parseInt(arrMatch[1], 16);
        const items = [...arrMatch[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]);
        items.forEach((hexVal, idx) => {
          map.set(start + idx, decodeHexUtf16(hexVal));
        });
        continue;
      }
      const seqMatch = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/.exec(line);
      if (seqMatch) {
        const start = parseInt(seqMatch[1], 16);
        const end = parseInt(seqMatch[2], 16);
        let targetCode = parseInt(seqMatch[3], 16);
        for (let cid = start; cid <= end; cid++) {
          map.set(cid, String.fromCodePoint(targetCode++));
        }
      }
    }
  }

  return map;
}

function parsePdfLiteralStringBytes(src: string, startIdx: number): { bytes: number[]; nextIdx: number } {
  const bytes: number[] = [];
  let i = startIdx + 1; // skip opening '('
  let depth = 1;

  while (i < src.length && depth > 0) {
    const ch = src.charCodeAt(i);
    if (ch === 0x5c) {
      // Backslash escape
      i++;
      if (i >= src.length) break;
      const esc = src[i];
      if (esc === 'n') {
        bytes.push(0x0a);
        i++;
      } else if (esc === 'r') {
        bytes.push(0x0d);
        i++;
      } else if (esc === 't') {
        bytes.push(0x09);
        i++;
      } else if (esc === 'b') {
        bytes.push(0x08);
        i++;
      } else if (esc === 'f') {
        bytes.push(0x0c);
        i++;
      } else if (esc === '(' || esc === ')' || esc === '\\') {
        bytes.push(esc.charCodeAt(0));
        i++;
      } else if (/[0-7]/.test(esc)) {
        let oct = esc;
        if (i + 1 < src.length && /[0-7]/.test(src[i + 1])) {
          i++;
          oct += src[i];
          if (i + 1 < src.length && /[0-7]/.test(src[i + 1])) {
            i++;
            oct += src[i];
          }
        }
        bytes.push(parseInt(oct, 8));
        i++;
      } else if (esc === '\r' || esc === '\n') {
        if (esc === '\r' && src[i + 1] === '\n') i++;
        i++;
      } else {
        bytes.push(src.charCodeAt(i));
        i++;
      }
    } else if (ch === 0x28) {
      depth++;
      bytes.push(ch);
      i++;
    } else if (ch === 0x29) {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
      bytes.push(ch);
      i++;
    } else {
      bytes.push(ch & 0xff);
      i++;
    }
  }

  return { bytes, nextIdx: i };
}

function decodeCidBytes(bytes: number[], cmap?: Map<number, string>): string {
  if (!cmap || cmap.size === 0) {
    return bytes.map((b) => String.fromCharCode(b)).join('');
  }
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const cid = (bytes[i] << 8) | bytes[i + 1];
    out += cmap.get(cid) ?? '';
  }
  return out;
}

function extractTextFromContentStream(
  content: string,
  fontCmaps: Map<string, Map<number, string>>
): string {
  const chunks: string[] = [];
  let activeFont = '';
  let i = 0;

  while (i < content.length) {
    // Font switch token: /f0 9.5 Tf
    if (content[i] === '/') {
      const m = /^\/([a-zA-Z0-9_-]+)\s+[\d.]+\s+Tf/.exec(content.slice(i));
      if (m) {
        activeFont = m[1];
        i += m[0].length;
        continue;
      }
    }

    // Literal string followed by Tj
    if (content[i] === '(') {
      const parsed = parsePdfLiteralStringBytes(content, i);
      const after = content.slice(parsed.nextIdx, parsed.nextIdx + 8);
      if (/^\s*Tj/.test(after)) {
        chunks.push(decodeCidBytes(parsed.bytes, fontCmaps.get(activeFont)));
      }
      i = parsed.nextIdx;
      continue;
    }

    // Hex string followed by Tj (pdf-lib encodes WinAnsi strings as <hex> Tj)
    if (content[i] === '<' && content[i + 1] !== '<') {
      const closeIdx = content.indexOf('>', i + 1);
      if (closeIdx !== -1) {
        const after = content.slice(closeIdx + 1, closeIdx + 9);
        if (/^\s*Tj/.test(after)) {
          const hex = content.slice(i + 1, closeIdx).replace(/\s+/g, '');
          const bytes: number[] = [];
          for (let h = 0; h + 1 < hex.length; h += 2) {
            bytes.push(parseInt(hex.slice(h, h + 2), 16));
          }
          chunks.push(decodeCidBytes(bytes, fontCmaps.get(activeFont)));
        }
        i = closeIdx + 1;
        continue;
      }
    }

    // Array [...] followed by TJ
    if (content[i] === '[') {
      let j = i + 1;
      const arrParts: string[] = [];
      let isTjArray = false;
      while (j < content.length) {
        if (content[j] === '(') {
          const parsed = parsePdfLiteralStringBytes(content, j);
          arrParts.push(decodeCidBytes(parsed.bytes, fontCmaps.get(activeFont)));
          j = parsed.nextIdx;
        } else if (content[j] === '<') {
          const closeIdx = content.indexOf('>', j + 1);
          if (closeIdx === -1) break;
          const hex = content.slice(j + 1, closeIdx).replace(/\s+/g, '');
          const bytes: number[] = [];
          for (let h = 0; h + 1 < hex.length; h += 2) {
            bytes.push(parseInt(hex.slice(h, h + 2), 16));
          }
          arrParts.push(decodeCidBytes(bytes, fontCmaps.get(activeFont)));
          j = closeIdx + 1;
        } else if (content[j] === ']') {
          const after = content.slice(j + 1, j + 9);
          if (/^\s*TJ/.test(after)) {
            isTjArray = true;
          }
          j++;
          break;
        } else {
          j++;
        }
      }
      if (isTjArray && arrParts.length > 0) {
        chunks.push(arrParts.join(''));
        i = j;
        continue;
      }
    }

    // Newline / text positioning hints help separate words across cells
    if (content[i] === 'T' && (content[i + 1] === 'm' || content[i + 1] === 'd' || content[i + 1] === '*')) {
      chunks.push(' ');
    }

    i++;
  }

  return chunks.join('');
}

function getStreamText(obj: unknown): string {
  if (!(obj instanceof PDFRawStream)) return '';
  const decoded = decodePDFRawStream(obj).decode();
  return Buffer.from(decoded).toString('latin1');
}

export async function extractPdfRenderedText(pdfBuffer: Uint8Array | Buffer): Promise<{
  pageCount: number;
  pageTexts: string[];
  fullText: string;
  metadata: {
    title?: string;
    author?: string;
    subject?: string;
  };
}> {
  const doc = await PDFDocument.load(toRealmUint8Array(pdfBuffer));
  const pages = doc.getPages();
  const pageTexts: string[] = [];

  for (const page of pages) {
    const fontCmaps = new Map<string, Map<number, string>>();
    const resources = page.node.Resources();
    const fontDict = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);

    if (fontDict) {
      for (const [keyObj, valRef] of fontDict.entries()) {
        const fontName = keyObj.asString().replace(/^\//, '');
        const resolvedFont = doc.context.lookupMaybe(valRef, PDFDict);
        if (!resolvedFont) continue;
        const toUnicodeRef = resolvedFont.get(PDFName.of('ToUnicode'));
        const toUnicodeObj = toUnicodeRef ? doc.context.lookup(toUnicodeRef) : undefined;
        if (toUnicodeObj instanceof PDFRawStream) {
          const cmapStr = getStreamText(toUnicodeObj);
          fontCmaps.set(fontName, parseToUnicodeCMap(cmapStr));
        }
      }
    }

    const contentsRef = page.node.get(PDFName.of('Contents'));
    const contentsObj = contentsRef ? doc.context.lookup(contentsRef) : undefined;
    const streamObjects: PDFRawStream[] = [];

    if (contentsObj instanceof PDFRawStream) {
      streamObjects.push(contentsObj);
    } else if (contentsObj instanceof PDFArray) {
      for (let idx = 0; idx < contentsObj.size(); idx++) {
        const item = doc.context.lookup(contentsObj.get(idx));
        if (item instanceof PDFRawStream) streamObjects.push(item);
      }
    }

    const combinedStream = streamObjects.map(getStreamText).join('\n');
    const extracted = extractTextFromContentStream(combinedStream, fontCmaps);
    pageTexts.push(extracted.replace(/\s+/g, ' ').trim());
  }

  return {
    pageCount: pages.length,
    pageTexts,
    fullText: pageTexts.join('\n'),
    metadata: {
      title: doc.getTitle(),
      author: doc.getAuthor(),
      subject: doc.getSubject(),
    },
  };
}
