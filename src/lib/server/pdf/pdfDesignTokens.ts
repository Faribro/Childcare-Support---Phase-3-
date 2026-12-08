/**
 * Golden Ratio (φ = 1.618) Design Tokens & Warm Monochrome + Crimson Palette
 * Strictly ZERO blue, cyan, teal, or green colors anywhere in the token set.
 */

export const PHI = 1.61803398875;

export const PAGE_METRICS = {
  paper: 'a4' as const,
  widthMm: 210,
  heightMm: 297,
  marginTopMm: 16,
  marginBottomMm: 18,
  marginLeftMm: 18,
  marginRightMm: 18,
  contentWidthMm: 174, // 210 - 18 - 18
  gutterMm: 4,
  majorColMm: 105, // 105 / 65 = 1.6154 ≈ φ
  minorColMm: 65,  // 105 + 4 + 65 = 174mm
  footerBandHeightPt: 40,
} as const;

export const TYPE_SCALE_PT = {
  micro: 7.5,
  body: 9.5,
  cardTitle: 12.1,
  sectionHeader: 15.4,
  heroTitle: 19.6,
} as const;

export const SPACING_PT = {
  xs: 4,
  sm: 6.5,
  md: 10.5,
  lg: 17,
  xl: 27.5,
} as const;

export const PDF_PALETTE = {
  white: '#FFFFFF',
  ivory: '#FFFDF9',
  cream: '#FAF6F0',
  parchment: '#F2EEEA',
  stoneLight: '#E2DCD6',
  stoneMid: '#C7BEB6',
  obsidian: '#1A1716',
  charcoal: '#5C544E',
  mutedInk: '#857C75',
  crimson: '#8C1D24',
  crimsonDark: '#5E1419',
  crimsonSoft: '#FAF2F2',
  crimsonBorder: '#D9A7AA',
  amber: '#D9822B',
  amberDark: '#7A4B12',
  amberSoft: '#FDF3E7',
  amberTint: '#FBF5EB',
  amberBorder: '#D6BA92',
  terracotta: '#C45335',
  terracottaSoft: '#FDF1ED',
} as const;

export function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return { r, g, b };
}

/**
 * Verifies no green-dominant (G > R) or blue-dominant (B > R) hex tokens exist.
 */
export function hasCoolBlueOrGreenCast(hex: string): boolean {
  const { r, g, b } = parseHexRgb(hex);
  if (r === g && g === b) return false; // pure neutral grayscale
  return g > r || b > r;
}

export function getAllDesignTokenHexes(): string[] {
  return Object.values(PDF_PALETTE);
}
