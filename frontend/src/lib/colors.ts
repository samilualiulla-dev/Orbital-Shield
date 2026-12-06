import type { Category, Tier } from '@/api/types';

/**
 * Colour values used from JavaScript (charts, WebGL, SVG). They mirror the CSS
 * custom properties in styles/tokens.css — change both together.
 */
export const UI = {
  bg: '#11171C',
  bg2: '#151D24',
  surface: '#1B242C',
  raised: '#26323B',
  surface2: '#202B34',
  selected: '#344757',
  border: '#303B44',
  borderSubtle: '#29333B',
  text1: '#E0E5E9',
  text2: '#A8B2BB',
  text3: '#84909A',
  accent: '#8298A9',
  accentHover: '#97ABBB',
  success: '#83A48F',
  warning: '#C5A36E',
  serious: '#CB8C69',
  critical: '#C47D79',
  neutral: '#909DA8',
  space: '#0C1116',
};

/**
 * Categorical hues, fixed order, never cycled. Muted (OKLCH chroma ≈ 0.11) but
 * validated on the panel surface: all-pairs normal-vision ΔE ≥ 15; CVD in the
 * 6–8 floor band, so every use carries a second encoding (labels, point size).
 */
export const CAT = {
  blue: '#5399D1',
  copper: '#CC8553',
  teal: '#04896A',
  mauve: '#A5679F',
  gray: '#8D9AA7',
  grayDim: '#66717D',
};

export const CATEGORY: Record<string, { label: string; color: string; size: number }> = {
  'payload-active': { label: 'Active payload', color: CAT.blue, size: 1.0 },
  'rocket-body': { label: 'Rocket body', color: CAT.copper, size: 0.85 },
  debris: { label: 'Debris', color: CAT.teal, size: 0.55 },
  'payload-inactive': { label: 'Inactive payload', color: CAT.mauve, size: 0.8 },
  'payload-unknown-status': { label: 'Payload, status unknown', color: CAT.gray, size: 0.8 },
  unknown: { label: 'Other / unknown', color: CAT.gray, size: 0.6 },
};
export const CATEGORY_ORDER: Category[] = ['payload-active', 'rocket-body', 'debris', 'payload-inactive', 'payload-unknown-status', 'unknown'];

export const TYPE_COLOR: Record<string, string> = {
  PAYLOAD: CAT.blue, 'ROCKET BODY': CAT.copper, DEBRIS: CAT.teal, UNKNOWN: CAT.gray, UNSPECIFIED: CAT.grayDim,
};
export const TYPE_ORDER = ['PAYLOAD', 'ROCKET BODY', 'DEBRIS', 'UNKNOWN', 'UNSPECIFIED'];

export const REGIME_COLOR: Record<string, string> = {
  LEO: CAT.blue, MEO: CAT.copper, GEO: CAT.teal, HEO: CAT.mauve, OTHER: CAT.gray, UNKNOWN: CAT.grayDim,
};
export const REGIME_ORDER = ['LEO', 'MEO', 'GEO', 'HEO', 'OTHER'];

/** Screening tiers are states, so they use the status colours (always with icon + label). */
export const TIER: Record<Tier, { cls: string; color: string; desc: string }> = {
  CRITICAL: { cls: 'critical', color: UI.critical, desc: 'Requires urgent expert assessment' },
  HIGH: { cls: 'serious', color: UI.serious, desc: 'Requires additional analysis' },
  MODERATE: { cls: 'warning', color: UI.warning, desc: 'Requires monitoring' },
  LOW: { cls: 'neutral', color: UI.neutral, desc: 'Low assessed concern' },
};
export const TIER_ORDER: Tier[] = ['CRITICAL', 'HIGH', 'MODERATE', 'LOW'];

/** Chart series in fixed order; a fifth series folds into neutral grey. */
export const SERIES = [CAT.blue, CAT.copper, CAT.teal, CAT.mauve, CAT.gray, CAT.grayDim];

/** Pair used wherever two objects are compared (conjunction primary / secondary). */
export const PAIR = { a: CAT.blue, b: CAT.copper };

/** Chart chrome. */
export const CHART = {
  grid: '#27313A',
  axis: UI.text3,
  text: UI.text1,
  cursor: UI.accent,
  marker: UI.serious,
  band: UI.accent,
  pointStroke: UI.surface,
};
