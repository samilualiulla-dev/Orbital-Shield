import type { Category, Tier } from '@/api/types';

/** Fixed categorical assignment (validated for colour-vision deficiency on the panel surface). */
export const CATEGORY: Record<string, { label: string; color: string; size: number }> = {
  'payload-active': { label: 'Active payload', color: '#338ced', size: 1.0 },
  'rocket-body': { label: 'Rocket body', color: '#e76624', size: 0.85 },
  debris: { label: 'Debris', color: '#00a888', size: 0.55 },
  'payload-inactive': { label: 'Inactive payload', color: '#d28e05', size: 0.8 },
  'payload-unknown-status': { label: 'Payload, status unknown', color: '#8a94a6', size: 0.8 },
  unknown: { label: 'Other / unknown', color: '#8a94a6', size: 0.6 },
};
export const CATEGORY_ORDER: Category[] = ['payload-active', 'rocket-body', 'debris', 'payload-inactive', 'payload-unknown-status', 'unknown'];

export const TYPE_COLOR: Record<string, string> = {
  PAYLOAD: '#338ced', 'ROCKET BODY': '#e76624', DEBRIS: '#00a888', UNKNOWN: '#8a94a6', UNSPECIFIED: '#5d6779',
};
export const TYPE_ORDER = ['PAYLOAD', 'ROCKET BODY', 'DEBRIS', 'UNKNOWN', 'UNSPECIFIED'];

export const REGIME_COLOR: Record<string, string> = {
  LEO: '#338ced', MEO: '#e76624', GEO: '#00a888', HEO: '#d28e05', OTHER: '#8a94a6', UNKNOWN: '#5d6779',
};
export const REGIME_ORDER = ['LEO', 'MEO', 'GEO', 'HEO', 'OTHER'];

export const TIER: Record<Tier, { cls: string; color: string; desc: string }> = {
  CRITICAL: { cls: 'critical', color: '#dc3c3d', desc: 'Requires urgent expert assessment' },
  HIGH: { cls: 'serious', color: '#f18a59', desc: 'Requires additional analysis' },
  MODERATE: { cls: 'warning', color: '#fbb315', desc: 'Requires monitoring' },
  LOW: { cls: 'neutral', color: '#8a94a6', desc: 'Low assessed concern' },
};
export const TIER_ORDER: Tier[] = ['CRITICAL', 'HIGH', 'MODERATE', 'LOW'];

export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
