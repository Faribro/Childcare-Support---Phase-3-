/**
 * Comic-Kids Warm Vector Artwork & Brand Logo Recoloring
 * Uses sharp to recolor public/alliance-india-logo.png strictly into warm obsidian (#1A1716),
 * Deep Alliance Crimson (#8C1D24), and muted amber accents on warm ivory (#FFFDF9),
 * eliminating 100% of blue and green pixels.
 */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { PDF_PALETTE, parseHexRgb } from './pdfDesignTokens';

let cachedWarmLogoPng: Buffer | null = null;
let warmLogoLoadPromise: Promise<Buffer> | null = null;

function resolveLogoFilePath(): string | null {
  const candidates = [
    path.join(process.cwd(), 'public', 'alliance-india-logo.png'),
    path.resolve(__dirname, '../../../../public/alliance-india-logo.png'),
    '/app/public/alliance-india-logo.png',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Fallback crisp warm vector emblem when running synchronously before sharp PNG warm-up completes.
 */
export const WARM_WORDMARK_FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 84" width="240" height="84">
  <rect x="2" y="2" width="236" height="80" rx="8" fill="${PDF_PALETTE.ivory}" stroke="${PDF_PALETTE.obsidian}" stroke-width="2"/>
  <path d="M20 62 C20 34, 42 20, 62 20 C62 42, 46 62, 20 62 Z" fill="${PDF_PALETTE.crimson}" stroke="${PDF_PALETTE.obsidian}" stroke-width="2"/>
  <circle cx="48" cy="30" r="7" fill="${PDF_PALETTE.amber}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.5"/>
  <text x="74" y="40" font-family="Plus Jakarta Sans, Noto Sans, sans-serif" font-size="22" font-weight="800" fill="${PDF_PALETTE.crimson}">Alliance</text>
  <text x="74" y="64" font-family="Plus Jakarta Sans, Noto Sans, sans-serif" font-size="18" font-weight="700" fill="${PDF_PALETTE.obsidian}">India</text>
</svg>`;

/**
 * Recolors public/alliance-india-logo.png into warm obsidian (#1A1716) and crimson (#8C1D24)
 * with strictly ZERO blue-dominant or green-dominant pixels.
 */
export async function getWarmMonochromeLogoPng(): Promise<Buffer> {
  if (cachedWarmLogoPng) return cachedWarmLogoPng;
  if (warmLogoLoadPromise) return warmLogoLoadPromise;

  warmLogoLoadPromise = (async () => {
    const logoPath = resolveLogoFilePath();
    if (!logoPath) {
      const rendered = await sharp(Buffer.from(WARM_WORDMARK_FALLBACK_SVG)).png().toBuffer();
      cachedWarmLogoPng = rendered;
      return rendered;
    }

    const { data, info } = await sharp(logoPath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const out = Buffer.from(data);
    const obsidian = parseHexRgb(PDF_PALETTE.obsidian);
    const crimson = parseHexRgb(PDF_PALETTE.crimson);
    const amber = parseHexRgb(PDF_PALETTE.amber);

    for (let i = 0; i < out.length; i += 4) {
      const r = out[i];
      const g = out[i + 1];
      const b = out[i + 2];
      const a = out[i + 3];

      if (a < 8) {
        out[i] = 255;
        out[i + 1] = 253;
        out[i + 2] = 249;
        out[i + 3] = 0;
        continue;
      }

      // White / near-white background pixels stay transparent/ivory
      const maxCh = Math.max(r, g, b);
      const minCh = Math.min(r, g, b);
      const chroma = maxCh - minCh;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      if (lum > 242 && chroma < 16) {
        out[i] = 255;
        out[i + 1] = 253;
        out[i + 2] = 249;
        out[i + 3] = 0;
        continue;
      }

      // Dark neutral strokes & geometric emblem -> obsidian (#1A1716)
      if (chroma < 30 && lum < 135) {
        const t = Math.max(0, Math.min(1, lum / 135));
        out[i] = Math.round(obsidian.r + t * 28);
        out[i + 1] = Math.round(obsidian.g + t * 22);
        out[i + 2] = Math.round(obsidian.b + t * 20);
      } else if (r > g + 25 && g > b + 15) {
        // Already warm orange/amber highlight -> warm amber Gold (#D9822B) or deep crimson
        const shade = lum > 170 ? amber : crimson;
        out[i] = shade.r;
        out[i + 1] = shade.g;
        out[i + 2] = shade.b;
      } else {
        // All cool teal / green / cyan / blue brand letters -> Deep Alliance Crimson (#8C1D24)
        const lumBoost = Math.max(0, Math.min(1, (lum - 90) / 140));
        out[i] = Math.min(255, Math.round(crimson.r + lumBoost * 36));
        out[i + 1] = Math.min(255, Math.round(crimson.g + lumBoost * 16));
        out[i + 2] = Math.min(255, Math.round(crimson.b + lumBoost * 16));
      }

      // Hard invariant: guarantee ZERO blue-dominant or green-dominant pixels
      if (out[i + 1] > out[i]) out[i + 1] = out[i];
      if (out[i + 2] > out[i]) out[i + 2] = out[i];
    }

    const resultPng = await sharp(out, {
      raw: {
        width: info.width,
        height: info.height,
        channels: 4,
      },
    })
      .trim({ threshold: 4 })
      .png({ compressionLevel: 9 })
      .toBuffer();

    cachedWarmLogoPng = resultPng;
    return resultPng;
  })();

  return warmLogoLoadPromise;
}

export function getCachedWarmLogoPng(): Buffer | null {
  return cachedWarmLogoPng;
}

/**
 * Trigger async warm-up cleanly at module load so even sync callers benefit once resolved.
 */
void getWarmMonochromeLogoPng().catch(() => {
  warmLogoLoadPromise = null;
});

function wrapBadgeSvg(inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">
  <rect x="2" y="2" width="28" height="28" rx="6" fill="${PDF_PALETTE.crimsonSoft}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.8"/>
  ${inner}
</svg>`;
}

export const SECTION_ICON_SVGS: Record<string, string> = {
  consent: wrapBadgeSvg(
    `<path d="M16 6 L24 9.5 V15.5 C24 20.5 20.4 24.5 16 26 C11.6 24.5 8 20.5 8 15.5 V9.5 Z" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <path d="M12.5 16 L15 18.5 L20 13" fill="none" stroke="${PDF_PALETTE.crimson}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
  ),
  demographics: wrapBadgeSvg(
    `<circle cx="16" cy="12" r="4" fill="${PDF_PALETTE.amberSoft}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <path d="M9.5 24 C9.5 19.5 22.5 19.5 22.5 24 Z" fill="${PDF_PALETTE.crimson}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>`
  ),
  banking: wrapBadgeSvg(
    `<rect x="7" y="10" width="18" height="13" rx="2" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <line x1="7" y1="14.5" x2="25" y2="14.5" stroke="${PDF_PALETTE.crimson}" stroke-width="2.2"/>
     <circle cx="20.5" cy="19" r="2" fill="${PDF_PALETTE.amber}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.2"/>`
  ),
  household: wrapBadgeSvg(
    `<path d="M7 15 L16 7.5 L25 15 V24 H7 Z" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6" stroke-linejoin="round"/>
     <rect x="13" y="17" width="6" height="7" fill="${PDF_PALETTE.amber}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.4"/>`
  ),
  health: wrapBadgeSvg(
    `<path d="M16 24 C16 24 8 18.8 8 13.2 C8 10.4 10.2 8.5 12.6 8.5 C14.3 8.5 15.5 9.5 16 10.6 C16.5 9.5 17.7 8.5 19.4 8.5 C21.8 8.5 24 10.4 24 13.2 C24 18.8 16 24 16 24 Z" fill="${PDF_PALETTE.crimson}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <path d="M11 15 H13.8 L15.2 12 L17 18 L18.4 15 H21" fill="none" stroke="${PDF_PALETTE.white}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
  ),
  nutrition: wrapBadgeSvg(
    `<path d="M8 15 H24 C23.5 20.5 20.2 24 16 24 C11.8 24 8.5 20.5 8 15 Z" fill="${PDF_PALETTE.amber}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <circle cx="13" cy="11.5" r="2" fill="${PDF_PALETTE.crimson}"/>
     <circle cx="19" cy="11.5" r="2" fill="${PDF_PALETTE.crimsonDark}"/>`
  ),
  education: wrapBadgeSvg(
    `<path d="M7.5 10 Q12 8.5 16 11 Q20 8.5 24.5 10 V22 Q20 20.5 16 23 Q12 20.5 7.5 22 Z" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <line x1="16" y1="11" x2="16" y2="23" stroke="${PDF_PALETTE.crimson}" stroke-width="1.8"/>`
  ),
  expenses: wrapBadgeSvg(
    `<rect x="8.5" y="7" width="15" height="18" rx="1.5" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <line x1="11.5" y1="12" x2="20.5" y2="12" stroke="${PDF_PALETTE.crimson}" stroke-width="1.8"/>
     <line x1="11.5" y1="16" x2="20.5" y2="16" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.4"/>
     <line x1="11.5" y1="20" x2="17" y2="20" stroke="${PDF_PALETTE.amber}" stroke-width="2"/>`
  ),
  review: wrapBadgeSvg(
    `<circle cx="16" cy="15" r="7.5" fill="${PDF_PALETTE.amberSoft}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <path d="M12.5 15 L15 17.5 L20 12.5" fill="none" stroke="${PDF_PALETTE.crimson}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
  ),
  documents: wrapBadgeSvg(
    `<path d="M7 10 H13 L15 12.5 H25 V23 H7 Z" fill="${PDF_PALETTE.white}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6" stroke-linejoin="round"/>
     <circle cx="19.5" cy="17.5" r="2.2" fill="${PDF_PALETTE.crimson}"/>`
  ),
  confidentiality: wrapBadgeSvg(
    `<rect x="9.5" y="14" width="13" height="10" rx="2" fill="${PDF_PALETTE.crimson}" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.6"/>
     <path d="M12.5 14 V11.5 C12.5 9.2 19.5 9.2 19.5 11.5 V14" fill="none" stroke="${PDF_PALETTE.obsidian}" stroke-width="1.8"/>`
  ),
  error: wrapBadgeSvg(
    `<path d="M16 7.5 L25 23.5 H7 Z" fill="${PDF_PALETTE.amberSoft}" stroke="${PDF_PALETTE.terracotta}" stroke-width="1.8" stroke-linejoin="round"/>
     <line x1="16" y1="13" x2="16" y2="18.5" stroke="${PDF_PALETTE.obsidian}" stroke-width="2" stroke-linecap="round"/>
     <circle cx="16" cy="21" r="1.1" fill="${PDF_PALETTE.obsidian}"/>`
  ),
};

export function collectAllSvgStrings(): string[] {
  return [
    WARM_WORDMARK_FALLBACK_SVG,
    ...Object.values(SECTION_ICON_SVGS),
  ];
}
