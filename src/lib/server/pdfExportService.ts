/**
 * Publication-Grade Survey PDF Export Service (Typst WASM + pdf-lib + sharp)
 * - Strict Golden Ratio (φ = 1.618) A4 proportions & modular type scale
 * - Comic-Kids warm editorial framing (#1A1716 1pt frames, #E2DCD6 2pt offset rules)
 * - Strictly warm monochrome + crimson + amber palette (ZERO blues, ZERO greens)
 * - Native HarfBuzz shaping for English (Plus Jakarta Sans / Noto Sans) and Hindi Devanagari
 * - Private GCS attachment fetching, Sharp compression, and multi-page PDF merging
 */

import fs from 'fs';
import path from 'path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler';
import {
  PAGE_METRICS,
  PDF_PALETTE,
  SPACING_PT,
  TYPE_SCALE_PT,
  parseHexRgb,
} from './pdf/pdfDesignTokens';
import {
  SECTION_ICON_SVGS,
  WARM_WORDMARK_FALLBACK_SVG,
  getCachedWarmLogoPng,
  getWarmMonochromeLogoPng,
} from './pdf/pdfArtworkSvg';
import {
  type ResolvedPdfAttachment,
  resolveAllSubmissionAttachments,
} from './pdf/attachmentResolver';
import {
  type MappedSurveyPdfData,
  type PdfCanonicalSection,
  mapSubmissionToPdfData,
} from './pdf/pdfDataMapper';

export interface PdfExportOptions {
  maskContactPhone?: boolean;
  attachments?: ResolvedPdfAttachment[];
  exportTimestampIso?: string;
}

function resolveFontsDir(): string {
  const candidates = [
    path.join(process.cwd(), 'public', 'fonts'),
    path.resolve(__dirname, '../../../public/fonts'),
    '/app/public/fonts',
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(process.cwd(), 'public', 'fonts');
}

function resolveWorkspaceDir(): string {
  return path.resolve(process.cwd());
}

let sharedCompiler: NodeCompiler | null = null;
let compileQueue: Promise<unknown> = Promise.resolve();
let jobSequence = 0;

function getCompiler(): NodeCompiler {
  if (!sharedCompiler) {
    const fontsDir = resolveFontsDir();
    const workspaceDir = resolveWorkspaceDir();
    sharedCompiler = NodeCompiler.create({
      workspace: workspaceDir,
      fontArgs: [{ fontPaths: [fontsDir] }],
    });
  }
  return sharedCompiler;
}

/**
 * Safely serializes an arbitrary UTF-8 string into a Typst quoted string literal.
 * Because it is wrapped in double quotes inside `#text("...")`, characters like
 * `#`, `$`, `[`, `]`, `<`, `>`, `(`, `)`, `\`, and Devanagari text never break Typst parsing.
 */
export function typstString(val: string): string {
  const normalized = (val ?? '').replace(/\r\n/g, '\n');
  const escaped = normalized
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

/**
 * Emits a Typst markup code expression `#("...")` inside `[...]` so strings are
 * rendered cleanly WITHOUT Typst smart quotes while remaining 100% immune to `#/$<>[]` syntax.
 */
export function typstCodeExpr(val: string): string {
  return `#(${typstString(val)})`;
}

function toPdfLibColor(hex: string) {
  const { r, g, b } = parseHexRgb(hex);
  return rgb(r / 255, g / 255, b / 255);
}

/**
 * Normalizes Node Buffer / foreign-realm Uint8Array into current JS realm Uint8Array
 * so pdf-lib's `instanceof Uint8Array` validator succeeds inside jsdom / VM contexts.
 */
function toRealmUint8Array(buf: Uint8Array | Buffer): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  const raw = buf as unknown as ArrayLike<number>;
  const copy = new Uint8Array(raw.length);
  copy.set(raw);
  return copy;
}

interface ShadowAssetMap {
  logoRelPath: string;
  sectionIconRelPaths: Record<string, string>;
  attachmentRelPaths: Record<string, string>;
  mappedFullPaths: string[];
}

function prepareTypstShadowAssets(
  compiler: NodeCompiler,
  jobTag: string,
  logoPng: Buffer | null,
  attachments: ResolvedPdfAttachment[]
): ShadowAssetMap {
  const workspaceDir = resolveWorkspaceDir();
  const mappedFullPaths: string[] = [];

  const registerShadow = (relName: string, content: Buffer): string => {
    const safeRel = `virtual-pdf-${jobTag}-${relName}`;
    const absPath = path.resolve(workspaceDir, safeRel);
    compiler.mapShadow(absPath, content);
    mappedFullPaths.push(absPath);
    return safeRel.replace(/\\/g, '/');
  };

  const logoRelPath = logoPng
    ? registerShadow('alliance-logo.png', logoPng)
    : registerShadow('alliance-logo.svg', Buffer.from(WARM_WORDMARK_FALLBACK_SVG, 'utf8'));

  const sectionIconRelPaths: Record<string, string> = {};
  for (const [key, svg] of Object.entries(SECTION_ICON_SVGS)) {
    sectionIconRelPaths[key] = registerShadow(`icon-${key}.svg`, Buffer.from(svg, 'utf8'));
  }

  const attachmentRelPaths: Record<string, string> = {};
  for (const att of attachments) {
    if (att.kind === 'image' && att.imageBuffer) {
      const ext = att.imageExt || 'jpg';
      attachmentRelPaths[att.slot] = registerShadow(`att-${att.slot}.${ext}`, att.imageBuffer);
    }
  }

  return {
    logoRelPath,
    sectionIconRelPaths,
    attachmentRelPaths,
    mappedFullPaths,
  };
}

function cleanupTypstShadowAssets(compiler: NodeCompiler, fullPaths: string[]): void {
  for (const absPath of fullPaths) {
    try {
      compiler.unmapShadow(absPath);
    } catch {
      // Ignore cleanup failures
    }
  }
}

/**
 * Generates pure Typst markup string adhering strictly to Golden Ratio geometry,
 * warm monochrome + crimson + amber tokens, and Comic-Kids card frames.
 */
export function buildSurveyTypstSource(
  data: MappedSurveyPdfData,
  assets: ShadowAssetMap,
  attachments: ResolvedPdfAttachment[]
): string {
  const P = PDF_PALETTE;
  const sigAtt = attachments.find((a) => a.slot === 'caregiverSignature');
  const attachmentPages = attachments.filter(
    (a) =>
      a.slot !== 'caregiverSignature' &&
      (a.kind === 'image' || a.kind === 'error')
  );
  const sigPageAtt =
    sigAtt && (sigAtt.kind === 'error' || (sigAtt.kind === 'pdf' && !assets.attachmentRelPaths[sigAtt.slot]))
      ? sigAtt
      : undefined;
  const typstAttachmentPages = [...attachmentPages, ...(sigPageAtt && sigPageAtt.kind === 'error' ? [sigPageAtt] : [])];

  const renderApprovalPill = () => {
    const fillHex =
      data.approvalStatus === 'APPROVED'
        ? P.crimsonSoft
        : data.approvalStatus === 'NEEDS CORRECTION'
        ? P.terracottaSoft
        : P.amberSoft;
    const textHex =
      data.approvalStatus === 'APPROVED'
        ? P.crimson
        : data.approvalStatus === 'NEEDS CORRECTION'
        ? P.terracotta
        : P.amberDark;
    const borderHex =
      data.approvalStatus === 'APPROVED'
        ? P.crimsonBorder
        : data.approvalStatus === 'NEEDS CORRECTION'
        ? P.terracotta
        : P.amberBorder;

    return `#box(fill: rgb(${typstString(fillHex)}), stroke: 0.9pt + rgb(${typstString(borderHex)}), radius: 3pt, inset: (x: 6pt, y: 3pt))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(textHex)}))[${typstCodeExpr(data.approvalBadgeLabel)}]]`;
  };

  const renderSectionHeader = (iconKey: string, num: string, title: string, subtitle: string) => {
    const iconRel = assets.sectionIconRelPaths[iconKey] || assets.sectionIconRelPaths.review;
    return `
#block(breakable: false, sticky: true, spacing: ${SPACING_PT.md}pt)[
  #grid(
    columns: (auto, 1fr, auto),
    column-gutter: 6.5pt,
    align: (left + horizon, left + horizon, right + horizon),
    [#image(${typstString(iconRel)}, width: 8mm)],
    [
      #text(size: ${TYPE_SCALE_PT.cardTitle}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(`${num}. ${title}`)}]
      #linebreak()
      #text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr(subtitle)}]
    ],
    [#box(fill: rgb(${typstString(P.crimsonSoft)}), stroke: 0.8pt + rgb(${typstString(P.obsidian)}), radius: 3pt, inset: (x: 5pt, y: 2.5pt))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(`SEC ${num}`)}]]]
  )
  #v(3pt)
  #line(length: 100%, stroke: 1.5pt + rgb(${typstString(P.crimson)}))
]
`;
  };

  const renderFieldGrid = (fields: PdfCanonicalSection['fields']) => {
    if (fields.length === 0) return '';
    // Balance 2-column grid so any dangling odd single-column cell spans full width cleanly
    let colCursor = 0;
    const normalizedFields = fields.map((f, idx) => {
      if (f.fullWidth) {
        colCursor = 0;
        return f;
      }
      const isLast = idx === fields.length - 1;
      const nextIsFull = idx + 1 < fields.length && Boolean(fields[idx + 1].fullWidth);
      const expandToFull = colCursor === 0 && (isLast || nextIsFull);
      colCursor = expandToFull ? 0 : (colCursor + 1) % 2;
      return expandToFull ? { ...f, fullWidth: true } : f;
    });
    const cells: string[] = [];
    for (const f of normalizedFields) {
      const valColor =
        f.highlight === 'crimson'
          ? P.crimson
          : f.highlight === 'amber'
          ? P.amberDark
          : P.obsidian;
      const cellContent = `grid.cell(colspan: ${f.fullWidth ? 2 : 1})[
        #block(width: 100%, fill: rgb(${typstString(P.cream)}), stroke: (bottom: 0.6pt + rgb(${typstString(P.stoneLight)})), inset: (x: 6pt, y: 4.5pt))[
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr(f.label.toUpperCase())}]
          #v(1.5pt)
          #text(size: ${TYPE_SCALE_PT.body}pt, weight: ${f.highlight ? '"bold"' : '"semibold"'}, fill: rgb(${typstString(valColor)}))[${typstCodeExpr(f.value)}]
        ]
      ]`;
      cells.push(cellContent);
    }

    return `
#box(fill: rgb(${typstString(P.stoneLight)}), radius: 4pt, inset: (right: 2pt, bottom: 2pt), width: 100%)[
  #block(fill: rgb(${typstString(P.white)}), stroke: 1pt + rgb(${typstString(P.obsidian)}), radius: 4pt, inset: 6.5pt, width: 100%)[
    #grid(
      columns: (1fr, 1fr),
      column-gutter: 6.5pt,
      row-gutter: 4pt,
      ${cells.join(',\n      ')}
    )
  ]
]
`;
  };

  const renderConsentSection = (sec: PdfCanonicalSection) => {
    const cb = sec.consentBlock!;
    const sigRel = assets.attachmentRelPaths.caregiverSignature;
    const signatureVisualBlock = sigRel
      ? `#align(center)[#image(${typstString(sigRel)}, height: 22mm, fit: "contain")]`
      : `#align(center)[#v(6pt)#text(size: ${TYPE_SCALE_PT.body}pt, style: "italic", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr(
          sigAtt?.kind === 'error'
            ? `Caregiver signature file unavailable: ${sigAtt.errorReason || 'Storage read error'}`
            : 'No digital caregiver signature attached to this submission record.'
        )}]#v(6pt)]`;

    return `
${renderSectionHeader(sec.key, sec.numberLabel, sec.title, sec.subtitle)}
#v(${SPACING_PT.xs}pt)
${renderFieldGrid(sec.fields)}
#v(${SPACING_PT.sm}pt)
#box(fill: rgb(${typstString(P.stoneLight)}), radius: 4pt, inset: (right: 2pt, bottom: 2pt), width: 100%)[
  #block(fill: rgb(${typstString(P.white)}), stroke: 1pt + rgb(${typstString(P.obsidian)}), radius: 4pt, inset: 8.5pt, width: 100%)[
    #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(cb.noticeTitleEn.toUpperCase())}]
    #v(3pt)
    #text(size: 8.8pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(cb.noticeBodyEn)}]
    #v(5pt)
    #block(fill: rgb(${typstString(P.cream)}), stroke: (left: 2pt + rgb(${typstString(P.amber)})), inset: (x: 7pt, y: 5pt), width: 100%)[
      #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.amberDark)}))[${typstCodeExpr(cb.noticeTitleHi)}]
      #v(2pt)
      #text(size: 8.8pt, fill: rgb(${typstString(P.obsidian)}), lang: "hi")[${typstCodeExpr(cb.noticeBodyHi)}]
    ]
    #v(${SPACING_PT.sm}pt)
    #block(breakable: false, width: 100%, fill: rgb(${typstString(P.ivory)}), stroke: 0.9pt + rgb(${typstString(P.stoneMid)}), radius: 3pt, inset: 6.5pt)[
      #metadata("consent-sig") <consent-signature>
      #grid(
        columns: (${PAGE_METRICS.minorColMm}mm, 1fr),
        column-gutter: 8pt,
        align: (left + horizon, center + horizon),
        [
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('DIGITAL SIGNATORY')}]
          #v(2pt)
          #text(size: ${TYPE_SCALE_PT.body}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(cb.signatoryName)}]
          #linebreak()
          #text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr(`Relation: ${cb.signatoryRelation}`)}]
          #linebreak()
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(cb.consentDecision)}]
        ],
        [
          #box(width: 100%, fill: rgb(${typstString(P.white)}), stroke: 0.8pt + rgb(${typstString(P.obsidian)}), radius: 3pt, inset: 4pt)[
            ${signatureVisualBlock}
          ]
        ]
      )
    ]
  ]
]
`;
  };

  const renderExpenseMatrix = (sec: PdfCanonicalSection) => {
    if (!sec.expenseMatrix) return '';
    const matrix = sec.expenseMatrix;
    const tableRows = matrix.rows
      .map(
        (r, i) => `
      table.cell(fill: rgb(${typstString(i % 2 === 0 ? P.white : P.cream)}))[#text(size: 8.8pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(r.category)}]],
      table.cell(fill: rgb(${typstString(i % 2 === 0 ? P.white : P.cream)}), align: right)[#text(size: 8.8pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(r.currentExpense)}]],
      table.cell(fill: rgb(${typstString(i % 2 === 0 ? P.white : P.cream)}), align: right)[#text(size: 8.8pt, weight: "semibold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(r.supportRequired)}]]`
      )
      .join(',\n');

    return `
#v(${SPACING_PT.sm}pt)
#box(fill: rgb(${typstString(P.stoneLight)}), radius: 4pt, inset: (right: 2pt, bottom: 2pt), width: 100%)[
  #block(fill: rgb(${typstString(P.white)}), stroke: 1pt + rgb(${typstString(P.obsidian)}), radius: 4pt, inset: 6.5pt, width: 100%)[
    #table(
      columns: (1fr, 40mm, 40mm),
      stroke: 0.6pt + rgb(${typstString(P.stoneLight)}),
      inset: (x: 6pt, y: 4.5pt),
      table.header(
        table.cell(fill: rgb(${typstString(P.parchment)}))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('EXPENSE / GRANT CATEGORY')}]],
        table.cell(fill: rgb(${typstString(P.parchment)}), align: right)[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('CURRENT ANNUAL COST')}]],
        table.cell(fill: rgb(${typstString(P.parchment)}), align: right)[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr('SUPPORT REQUIRED')}]]
      ),
      ${tableRows},
      table.cell(fill: rgb(${typstString(P.crimsonSoft)}))[#text(size: 9pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('TOTAL ANNUAL AMOUNT')}]],
      table.cell(fill: rgb(${typstString(P.crimsonSoft)}), align: right)[#text(size: 9pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(matrix.totalCurrentExpense)}]],
      table.cell(fill: rgb(${typstString(P.crimsonSoft)}), align: right)[#text(size: 9.5pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(matrix.totalSupportRequired)}]]
    )
  ]
]
`;
  };

  const renderSection = (sec: PdfCanonicalSection) => {
    if (!sec.applicable) {
      return `
#v(${SPACING_PT.md}pt)
${renderSectionHeader(sec.key, sec.numberLabel, sec.title, sec.subtitle)}
#v(${SPACING_PT.xs}pt)
#block(breakable: false, fill: rgb(${typstString(P.parchment)}), stroke: 0.9pt + rgb(${typstString(P.stoneMid)}), radius: 4pt, inset: (x: 8pt, y: 6pt), width: 100%)[
  #text(size: ${TYPE_SCALE_PT.body}pt, weight: "bold", fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr('Not applicable')}]
  #h(6pt)
  #text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr(sec.note || 'Skipped for the selected support category.')}]
]
`;
    }

    if (sec.key === 'consent' && sec.consentBlock) {
      return `#v(${SPACING_PT.sm}pt)\n${renderConsentSection(sec)}`;
    }

    return `
#v(${SPACING_PT.md}pt)
${renderSectionHeader(sec.key, sec.numberLabel, sec.title, sec.subtitle)}
#v(${SPACING_PT.xs}pt)
${renderFieldGrid(sec.fields)}
${sec.key === 'expenses' ? renderExpenseMatrix(sec) : ''}
`;
  };

  const renderDocumentsIndexSection = () => {
    const docRows = data.documentIndex
      .map((row, idx) => {
        const bg = idx % 2 === 0 ? P.white : P.cream;
        const statusColor =
          row.statusTone === 'crimson'
            ? P.crimson
            : row.statusTone === 'amber'
            ? P.amberDark
            : row.statusTone === 'terracotta'
            ? P.terracotta
            : P.mutedInk;

        let pageExpr = typstCodeExpr(row.pageRef || '—');
        if (row.slot === 'caregiverSignature' && sigAtt && sigAtt.kind === 'image') {
          pageExpr = `#context { let m = query(<consent-signature>); if m.len() > 0 { "Page " + str(counter(page).at(m.first().location()).first()) + " (Consent)" } else { "Page 1 (Consent)" } }`;
        } else {
          const isTypstAttachmentPage = typstAttachmentPages.some((a) => a.slot === row.slot);
          if (isTypstAttachmentPage) {
            const lbl = `<att-${row.slot}>`;
            pageExpr = `#context { let m = query(${lbl}); if m.len() > 0 { "Page " + str(counter(page).at(m.first().location()).first()) } else { "—" } }`;
          }
        }

        return `
        table.cell(fill: rgb(${typstString(bg)}))[#text(size: 8.8pt, weight: "semibold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(row.documentType)}]],
        table.cell(fill: rgb(${typstString(bg)}))[#text(size: 8.5pt, weight: "bold", fill: rgb(${typstString(statusColor)}))[${typstCodeExpr(row.status)}]],
        table.cell(fill: rgb(${typstString(bg)}))[#text(size: 8.5pt, fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr(row.uploadDate)}]],
        table.cell(fill: rgb(${typstString(bg)}), align: right)[#text(size: 8.5pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${pageExpr}]]`;
      })
      .join(',\n');

    return `
#v(${SPACING_PT.md}pt)
${renderSectionHeader('documents', '10', 'Uploaded Documents Index', 'Inventory of digital signature, KYC proofs, and academic attachments')}
#v(${SPACING_PT.xs}pt)
#box(fill: rgb(${typstString(P.stoneLight)}), radius: 4pt, inset: (right: 2pt, bottom: 2pt), width: 100%)[
  #block(fill: rgb(${typstString(P.white)}), stroke: 1pt + rgb(${typstString(P.obsidian)}), radius: 4pt, inset: 6.5pt, width: 100%)[
    #table(
      columns: (1fr, 44mm, 34mm, 28mm),
      stroke: 0.6pt + rgb(${typstString(P.stoneLight)}),
      inset: (x: 6pt, y: 4.5pt),
      table.header(
        table.cell(fill: rgb(${typstString(P.parchment)}))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('DOCUMENT TYPE')}]],
        table.cell(fill: rgb(${typstString(P.parchment)}))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('STATUS')}]],
        table.cell(fill: rgb(${typstString(P.parchment)}))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr('UPLOAD DATE')}]],
        table.cell(fill: rgb(${typstString(P.parchment)}), align: right)[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr('PAGE')}]]
      ),
      ${docRows}
    )
  ]
]
`;
  };

  const renderAttachmentPages = () => {
    if (typstAttachmentPages.length === 0) return '';

    return typstAttachmentPages
      .map((att) => {
        const lbl = `<att-${att.slot}>`;
        const relPath = assets.attachmentRelPaths[att.slot];
        const uploadedStr = data.documentIndex.find((d) => d.slot === att.slot)?.uploadDate || '—';

        const frameBody =
          att.kind === 'image' && relPath
            ? `#align(center + horizon)[#image(${typstString(relPath)}, width: 162mm, height: 198mm, fit: "contain")]`
            : `#align(center + horizon)[
                #block(fill: rgb(${typstString(P.terracottaSoft)}), stroke: 1pt + rgb(${typstString(P.terracotta)}), radius: 4pt, inset: 14pt, width: 140mm)[
                  #grid(
                    columns: (auto, 1fr),
                    column-gutter: 8pt,
                    align: (left + horizon, left + horizon),
                    [#image(${typstString(assets.sectionIconRelPaths.error)}, width: 9mm)],
                    [
                      #text(size: ${TYPE_SCALE_PT.cardTitle}pt, weight: "bold", fill: rgb(${typstString(P.terracotta)}))[${typstCodeExpr('Attachment Preview Unavailable')}]
                      #v(3pt)
                      #text(size: ${TYPE_SCALE_PT.body}pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(att.errorReason || 'This document could not be embedded.')}]
                    ]
                  )
                ]
              ]`;

        return `
#pagebreak()
#block(width: 100%, height: 100%)[
  #metadata(${typstString(att.slot)}) ${lbl}
  #grid(
    columns: (1fr, auto),
    align: (left + horizon, right + horizon),
    [
      #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(`SUPPORTING DOCUMENT ATTACHMENT  ·  ${att.sectionRef.toUpperCase()}`)}]
      #linebreak()
      #text(size: ${TYPE_SCALE_PT.sectionHeader}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(att.label)}]
    ],
    [#box(fill: rgb(${typstString(P.crimsonSoft)}), stroke: 0.9pt + rgb(${typstString(P.obsidian)}), radius: 3pt, inset: (x: 6pt, y: 3pt))[#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(data.beneficiaryId)}]]]
  )
  #v(4pt)
  #line(length: 100%, stroke: 1.5pt + rgb(${typstString(P.crimson)}))
  #v(${SPACING_PT.sm}pt)
  #box(fill: rgb(${typstString(P.stoneLight)}), radius: 4pt, inset: (right: 2pt, bottom: 2pt), width: 100%, height: 214mm)[
    #block(fill: rgb(${typstString(P.white)}), stroke: 1pt + rgb(${typstString(P.obsidian)}), radius: 4pt, inset: 6mm, width: 100%, height: 100%)[
      ${frameBody}
    ]
  ]
  #v(${SPACING_PT.sm}pt)
  #block(fill: rgb(${typstString(P.cream)}), stroke: 0.9pt + rgb(${typstString(P.obsidian)}), radius: 3pt, inset: (x: 8pt, y: 5pt), width: 100%)[
    #grid(
      columns: (1fr, 1fr, auto),
      column-gutter: 8pt,
      [#text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.charcoal)}))[#strong[${typstCodeExpr('Beneficiary:')}] ${typstCodeExpr(`${data.childName} (${data.beneficiaryId})`)}]],
      [#text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.charcoal)}))[#strong[${typstCodeExpr('Uploaded:')}] ${typstCodeExpr(uploadedStr)}]],
      [#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(att.kind === 'error' ? 'UNAVAILABLE' : 'VERIFIED ATTACHMENT')}]]
    )
  ]
]
`;
      })
      .join('\n');
  };

  const renderedSections = data.sections.map(renderSection).join('\n');

  return `
#set document(
  title: ${typstString(`Survey Report - ${data.beneficiaryId}`)},
  author: "India HIV/AIDS Alliance"
)

#set page(
  paper: "a4",
  margin: (
    top: ${PAGE_METRICS.marginTopMm}mm,
    bottom: ${PAGE_METRICS.marginBottomMm}mm,
    left: ${PAGE_METRICS.marginLeftMm}mm,
    right: ${PAGE_METRICS.marginRightMm}mm,
  ),
  header: context {
    if counter(page).get().first() > 1 {
      block(width: 100%, inset: (bottom: 3pt), stroke: (bottom: 0.8pt + rgb(${typstString(P.stoneLight)})))[
        #grid(
          columns: (1fr, auto),
          [#text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr('INDIA HIV/AIDS ALLIANCE  ·  BENEFICIARY SURVEY REPORT')}]],
          [#text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr(`${data.childName}  |  ${data.beneficiaryId}`)}]]
        )
      ]
    }
  },
)

#set text(
  font: ("Plus Jakarta Sans", "Noto Sans", "Noto Sans Devanagari"),
  size: ${TYPE_SCALE_PT.body}pt,
  fill: rgb(${typstString(P.obsidian)}),
  lang: "en",
)

#set par(leading: 0.62em, spacing: 0.7em)

// =========================================================================
// COVER MASTHEAD & GOLDEN-RATIO SPLIT (105mm : 65mm)
// =========================================================================
#box(fill: rgb(${typstString(P.stoneLight)}), radius: 5pt, inset: (right: 2.5pt, bottom: 2.5pt), width: 100%)[
  #block(fill: rgb(${typstString(P.ivory)}), stroke: 1.2pt + rgb(${typstString(P.obsidian)}), radius: 5pt, inset: 10.5pt, width: 100%)[
    #grid(
      columns: (1fr, auto),
      align: (left + horizon, right + horizon),
      [#image(${typstString(assets.logoRelPath)}, height: 13mm)],
      [
        #align(right)[
          ${renderApprovalPill()}
          #v(3pt)
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr('INDIA HIV/AIDS ALLIANCE')}]
          #linebreak()
          #text(size: ${TYPE_SCALE_PT.micro}pt, fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr(`Generated: ${data.exportTimestamp}`)}]
        ]
      ]
    )
    #v(6.5pt)
    #line(length: 100%, stroke: 1.8pt + rgb(${typstString(P.crimson)}))
    #v(8.5pt)
    #grid(
      columns: (${PAGE_METRICS.majorColMm - 7}mm, 1fr),
      column-gutter: ${PAGE_METRICS.gutterMm}mm,
      [
        #box(fill: rgb(${typstString(P.amberSoft)}), stroke: 0.8pt + rgb(${typstString(P.amberBorder)}), radius: 2.5pt, inset: (x: 5pt, y: 2pt))[
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.amberDark)}))[${typstCodeExpr('CHILD NUTRITION & EDUCATION SUPPORT PROGRAMME')}]
        ]
        #v(4.5pt)
        #text(size: ${TYPE_SCALE_PT.heroTitle}pt, weight: "bold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(data.childName)}]
        #v(2pt)
        #text(size: ${TYPE_SCALE_PT.cardTitle}pt, weight: "semibold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(`Beneficiary ID: ${data.beneficiaryId}`)}]
        #v(5pt)
        #grid(
          columns: (1fr, 1fr),
          column-gutter: 8pt,
          row-gutter: 6.5pt,
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('STATE & DISTRICT')}]
            #linebreak()
            #text(size: 9pt, weight: "semibold")[${typstCodeExpr(`${data.state} / ${data.district}`)}]
          ],
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('AGE & GENDER')}]
            #linebreak()
            #text(size: 9pt, weight: "semibold")[${typstCodeExpr(data.ageGenderSummary)}]
          ],
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('PRIMARY CAREGIVER')}]
            #linebreak()
            #text(size: 9pt, weight: "semibold")[${typstCodeExpr(`${data.caregiverName} (${data.caregiverRelation})`)}]
          ],
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('FIELD WORKER')}]
            #linebreak()
            #text(size: 9pt, weight: "semibold")[${typstCodeExpr(data.fieldWorkerName)}]
          ],
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('SURVEY VISIT / SUBMITTED')}]
            #linebreak()
            #text(size: 8.5pt)[${typstCodeExpr(`${data.visitDate}  ·  ${data.submittedAt}`)}]
          ],
          [
            #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('ANNUAL EDUCATION COST / GRANT')}]
            #linebreak()
            #text(size: 9pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr(`${data.totalAnnualCost} / ${data.totalRequiredSupport}`)}]
          ],
        )
      ],
      [
        #block(fill: rgb(${typstString(P.cream)}), stroke: 0.8pt + rgb(${typstString(P.obsidian)}), radius: 3pt, inset: 7pt, width: 100%)[
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimson)}))[${typstCodeExpr('SELECTED SUPPORT SCOPE')}]
          #v(3pt)
          #text(size: 8.6pt, weight: "semibold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(data.selectedCategoryLabels.join(', '))}]
          #v(6pt)
          #line(length: 100%, stroke: 0.5pt + rgb(${typstString(P.stoneMid)}))
          #v(5pt)
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('REVIEW STATUS')}]
          #v(2pt)
          #text(size: 8.2pt, weight: "semibold", fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(data.approvalBadgeLabel)}]
          #v(6pt)
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('IMPLEMENTING PARTNER')}]
          #v(2pt)
          #text(size: 8.0pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(data.organizationName)}]
          #v(6pt)
          #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.mutedInk)}))[${typstCodeExpr('RECORD UUID')}]
          #v(2pt)
          #text(size: 7.4pt, fill: rgb(${typstString(P.charcoal)}))[${typstCodeExpr(data.recordUuid)}]
        ]
      ]
    )
  ]
]

#v(${SPACING_PT.sm}pt)

// =========================================================================
// CONFIDENTIALITY NOTICE BAND
// =========================================================================
#block(breakable: false, fill: rgb(${typstString(P.crimsonSoft)}), stroke: 1pt + rgb(${typstString(P.crimsonBorder)}), radius: 4pt, inset: 8pt, width: 100%)[
  #grid(
    columns: (auto, 1fr),
    column-gutter: 8pt,
    align: (left + horizon, left + horizon),
    [#image(${typstString(assets.sectionIconRelPaths.confidentiality)}, width: 8mm)],
    [
      #text(size: ${TYPE_SCALE_PT.micro}pt, weight: "bold", fill: rgb(${typstString(P.crimsonDark)}))[${typstCodeExpr('CONFIDENTIALITY & PROGRAMME PRIVACY NOTICE')}]
      #v(2pt)
      #text(size: 8.2pt, fill: rgb(${typstString(P.obsidian)}))[${typstCodeExpr(
        'Confidential - contains personal and programme information. For authorized internal use only. Do not forward or distribute. Unauthorized disclosure, copying, or dissemination is strictly prohibited.'
      )}]
    ]
  )
]

${renderedSections}

${renderDocumentsIndexSection()}

${renderAttachmentPages()}
`;
}

function compileTypstSync(
  data: MappedSurveyPdfData,
  logoPng: Buffer | null,
  attachments: ResolvedPdfAttachment[]
): { pdfBuffer: Buffer; pageCount: number } {
  const compiler = getCompiler();
  const jobTag = `j${++jobSequence}`;
  const assets = prepareTypstShadowAssets(compiler, jobTag, logoPng, attachments);

  try {
    const typstSrc = buildSurveyTypstSource(data, assets, attachments);
    const compileRes = compiler.compile({ mainFileContent: typstSrc });

    if (compileRes.hasError() || !compileRes.result) {
      const diagnostics = compileRes.takeError()?.shortDiagnostics || [];
      console.error('[PDF_EXPORT] Typst compilation diagnostics:', diagnostics);
      throw new Error('Failed to compile survey PDF document.');
    }

    const pageCount = compileRes.result.numOfPages;
    const pdfBuffer = compiler.pdf(compileRes.result);
    return { pdfBuffer: Buffer.from(pdfBuffer), pageCount };
  } finally {
    cleanupTypstShadowAssets(compiler, assets.mappedFullPaths);
  }
}

async function compileTypstSerialized(
  data: MappedSurveyPdfData,
  logoPng: Buffer | null,
  attachments: ResolvedPdfAttachment[]
): Promise<{ pdfBuffer: Buffer; pageCount: number }> {
  const run = compileQueue.then(() => compileTypstSync(data, logoPng, attachments));
  compileQueue = run.catch(() => undefined);
  return run;
}

/**
 * Merges readable uploaded PDF attachment pages onto warm framed A4 Comic-Kids pages,
 * stamps accurate `Page X of Y` footers and standard PDF metadata across ALL pages.
 */
async function finalizeMergedPdfDocument(
  basePdfBuffer: Buffer,
  data: MappedSurveyPdfData,
  pdfAttachments: ResolvedPdfAttachment[]
): Promise<Buffer> {
  const outDoc = await PDFDocument.load(toRealmUint8Array(basePdfBuffer));

  // Merge each uploaded PDF attachment neatly inside a framed A4 sheet
  for (const att of pdfAttachments) {
    if (att.kind !== 'pdf' || !att.pdfBuffer) continue;

    let srcDoc: PDFDocument;
    try {
      srcDoc = await PDFDocument.load(toRealmUint8Array(att.pdfBuffer), { ignoreEncryption: false });
    } catch {
      continue;
    }

    const srcIndices = srcDoc.getPageIndices();
    const helveticaBold = await outDoc.embedFont(StandardFonts.HelveticaBold);
    const helveticaReg = await outDoc.embedFont(StandardFonts.Helvetica);

    for (let p = 0; p < srcIndices.length; p++) {
      const [embeddedPage] = await outDoc.embedPdf(srcDoc, [p]);
      const a4W = 595.28;
      const a4H = 841.89;
      const page = outDoc.addPage([a4W, a4H]);

      // Warm ivory subtle backdrop inside margin
      page.drawRectangle({
        x: 51,
        y: 66,
        width: a4W - 102,
        height: a4H - 114,
        color: toPdfLibColor(PDF_PALETTE.white),
        borderColor: toPdfLibColor(PDF_PALETTE.obsidian),
        borderWidth: 1,
      });

      // Top crimson accent bar
      page.drawRectangle({
        x: 51,
        y: a4H - 48,
        width: a4W - 102,
        height: 2,
        color: toPdfLibColor(PDF_PALETTE.crimson),
      });

      page.drawText(`${att.label}  (Document Page ${p + 1} of ${srcIndices.length})`, {
        x: 56,
        y: a4H - 40,
        size: 10.5,
        font: helveticaBold,
        color: toPdfLibColor(PDF_PALETTE.obsidian),
      });

      page.drawText(`ID: ${data.beneficiaryId}  |  ${data.childName}`, {
        x: a4W - 220,
        y: a4H - 39,
        size: 8,
        font: helveticaReg,
        color: toPdfLibColor(PDF_PALETTE.crimson),
      });

      // Scale uploaded PDF page proportionally inside the Comic frame
      const availW = a4W - 122;
      const availH = a4H - 144;
      const dims = embeddedPage.scale(1);
      const scale = Math.min(availW / dims.width, availH / dims.height);
      const drawW = dims.width * scale;
      const drawH = dims.height * scale;
      const drawX = 51 + (a4W - 102 - drawW) / 2;
      const drawY = 76 + (availH - drawH) / 2;

      page.drawPage(embeddedPage, {
        x: drawX,
        y: drawY,
        width: drawW,
        height: drawH,
      });
    }
  }

  // Stamp consistent warm running footer ("Page X of Y") and clean metadata across every page
  const totalPages = outDoc.getPageCount();
  const fontReg = await outDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await outDoc.embedFont(StandardFonts.HelveticaBold);
  const safeAsciiId = data.beneficiaryId.replace(/[^\x20-\x7E]/g, '-');

  for (let idx = 0; idx < totalPages; idx++) {
    const page = outDoc.getPage(idx);
    const { width } = page.getSize();
    const leftX = 51; // 18mm
    const rightMarginX = width - 51;

    page.drawLine({
      start: { x: leftX, y: 38 },
      end: { x: rightMarginX, y: 38 },
      thickness: 0.75,
      color: toPdfLibColor(PDF_PALETTE.stoneLight),
    });

    page.drawText(
      `Confidential - India HIV/AIDS Alliance  |  Beneficiary ID: ${safeAsciiId}`,
      {
        x: leftX,
        y: 25,
        size: 7.5,
        font: fontReg,
        color: toPdfLibColor(PDF_PALETTE.mutedInk),
      }
    );

    const pageStr = `Page ${idx + 1} of ${totalPages}`;
    const pageStrWidth = fontBold.widthOfTextAtSize(pageStr, 7.5);
    page.drawText(pageStr, {
      x: rightMarginX - pageStrWidth,
      y: 25,
      size: 7.5,
      font: fontBold,
      color: toPdfLibColor(PDF_PALETTE.crimson),
    });
  }

  outDoc.setTitle(`Survey Report - ${data.beneficiaryId}`);
  outDoc.setAuthor('India HIV/AIDS Alliance');
  outDoc.setSubject('Confidential Child Support Assessment Report');
  outDoc.setCreator('Childcare Support Phase 3');

  const finalBytes = await outDoc.save();
  return Buffer.from(finalBytes);
}

/**
 * Full async PDF pipeline used by `/api/submissions/[submissionId]/export`.
 * Fetches private attachments, optimizes photos, compiles via Typst WASM, merges uploaded PDFs,
 * and stamps final unified pagination.
 */
export async function generateBeneficiaryPdfBufferAsync(
  record: Record<string, any>,
  options: PdfExportOptions = {}
): Promise<{
  buffer: Buffer;
  mappedData: MappedSurveyPdfData;
  attachments: ResolvedPdfAttachment[];
  pageCount: number;
}> {
  const [logoPng, attachments] = await Promise.all([
    getWarmMonochromeLogoPng(),
    options.attachments
      ? Promise.resolve(options.attachments)
      : resolveAllSubmissionAttachments(record),
  ]);

  const pdfAttachments = attachments.filter((a) => a.kind === 'pdf' && a.pdfBuffer);

  // Pass 1 Typst compilation to determine base summary/image page count
  const initialData = mapSubmissionToPdfData(record, {
    ...options,
    attachments,
  });

  const pass1 = await compileTypstSerialized(initialData, logoPng, attachments);

  let basePdfBuffer = pass1.pdfBuffer;

  // If uploaded multi-page/single-page PDFs will be appended via pdf-lib, assign their exact page ranges
  if (pdfAttachments.length > 0) {
    let cursor = pass1.pageCount + 1;
    for (const att of pdfAttachments) {
      const count = Math.max(1, att.pdfPageCount || 1);
      att.pageLabel = count > 1 ? `Pages ${cursor}–${cursor + count - 1}` : `Page ${cursor}`;
      cursor += count;
    }
    const updatedData = mapSubmissionToPdfData(record, {
      ...options,
      attachments,
    });
    const pass2 = await compileTypstSerialized(updatedData, logoPng, attachments);
    basePdfBuffer = pass2.pdfBuffer;

    const finalBuffer = await finalizeMergedPdfDocument(basePdfBuffer, updatedData, pdfAttachments);
    const totalPages = (await PDFDocument.load(toRealmUint8Array(finalBuffer))).getPageCount();
    return {
      buffer: finalBuffer,
      mappedData: updatedData,
      attachments,
      pageCount: totalPages,
    };
  }

  const finalBuffer = await finalizeMergedPdfDocument(basePdfBuffer, initialData, []);
  return {
    buffer: finalBuffer,
    mappedData: initialData,
    attachments,
    pageCount: pass1.pageCount,
  };
}

/**
 * Synchronous Typst PDF generator for lightweight unit assertions and non-attachment callers.
 */
export function generateBeneficiaryPdfBuffer(
  record: Record<string, any>,
  options: PdfExportOptions = {}
): Buffer {
  const mappedData = mapSubmissionToPdfData(record, options);
  const { pdfBuffer } = compileTypstSync(
    mappedData,
    getCachedWarmLogoPng(),
    options.attachments || []
  );
  return pdfBuffer;
}
