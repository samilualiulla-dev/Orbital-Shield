export type Tier = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
export type Category = 'payload-active' | 'payload-inactive' | 'payload-unknown-status' | 'rocket-body' | 'debris' | 'unknown';

export interface DataMode { mode: 'real' | 'demo' | 'empty'; real_objects: number; synthetic_objects: number }

export interface Status {
  time: string;
  data_mode: DataMode;
  element_sets: number;
  newest_epoch: string | null;
  median_epoch: string | null;
  last_ingestion: Record<string, { dataset: string; status: string; time: string; message: string | null }>;
  last_screening: { id: number; time: string; events: number; window_end: string } | null;
  jobs: { id: number; kind: string; progress: number }[];
  unread_notifications: number;
  integrations: { spacetrack: boolean; ai_provider: boolean; auto_update: boolean; eop: string };
}

export interface ObjectSummary {
  norad_id: number;
  name: string | null;
  intl_designator: string | null;
  object_type: string | null;
  category: Category;
  ops_status: string | null;
  ops_status_text: string | null;
  owner: string | null;
  regime: string | null;
  apogee_km: number | null;
  perigee_km: number | null;
  period_min: number | null;
  inclination: number | null;
  latest_epoch: string | null;
  data_age_days: number | null;
  quality: string[];
  element_sets: number;
  is_synthetic: boolean;
  constellations: string[];
}

export interface ElementSet {
  id: number; epoch: string; source: string; fetched_at: string;
  mean_motion: number; eccentricity: number; inclination: number; raan: number; arg_of_pericenter: number;
  mean_anomaly: number; bstar: number; mean_motion_dot: number; mean_motion_ddot: number;
  element_set_no: number | null; rev_at_epoch: number | null;
  semi_major_axis_km: number; period_min: number; apogee_km: number; perigee_km: number;
}

export interface Membership { group: string; method: string; evidence: string | null; first_seen: string; last_seen: string }

export interface ObjectDetail extends ObjectSummary {
  launch_date: string | null; launch_site: string | null; decay_date: string | null;
  rcs_m2: number | null; rcs_size: string | null; satcat_source: string | null; satcat_updated_at: string | null;
  first_seen: string; memberships: Membership[]; latest_elements: ElementSet | null;
  quality_detail: { labels: string[]; reasons: Record<string, string>; data_age_days: number | null; element_sets: number; source: string | null; caveat: string };
}

export interface ConjunctionEvent {
  id: number; run_id: number | null; origin: string;
  primary: { norad_id: number; name: string | null };
  secondary: { norad_id: number; name: string | null };
  tca: string; miss_distance_km: number; relative_speed_km_s: number | null;
  ric_km: { radial: number | null; in_track: number | null; cross_track: number | null };
  screening_tier: Tier; tier_reason: string; data_confidence: string;
  pc: number | null; pc_status: 'unavailable' | 'computed' | 'experimental' | 'reported'; pc_method: string | null; pc_note: string | null;
  element_epochs: { primary: string | null; secondary: string | null };
  analysis_time: string;
  partner_risk: { risk_score: number; risk_class: string; explanation: string; model?: string | null; assessed_at?: string | null } | null;
}

export interface ScreeningRun {
  id: number; started_at: string; window: [string, string];
  params: { hours: number; threshold_km: number; step_s: number; population: string; excluded_stale_elements: number; stats?: Record<string, unknown> };
  objects: number; method: string;
}

export interface OrbitalEvent {
  id: number; kind: string; norad_id: number | null; name: string | null; event_time: string; detected_at: string;
  label: string; method: string; score: number | null; status: string; evidence: Record<string, any>;
}

export interface Job { id: number; kind: string; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; message: string | null; result: Record<string, any> }

// ------------------------------------------------------------ provenance / characteristics
export interface ProvValue {
  value: unknown; provider: string; external_id: string | null; source_time: string | null;
  retrieved_at: string | null; note: string | null;
}
export interface ProvField { key: string; label: string; unit: string | null; values: ProvValue[]; status: 'available' | 'unavailable' | 'conflict' }
export type DiscosState = 'found' | 'not-found' | 'not-synced' | 'not-configured' | 'synthetic';
export interface Characteristics {
  norad_id: number;
  availability: { orbit: boolean; satcat: boolean; discos: DiscosState; element_sets: number; physical: boolean };
  discos: null | { status: string; external_id: string | null; retrieved_at: string | null; source_updated_at: string | null;
    identity: { status?: string; cospar_check?: string; catalogue_cospar?: string | null; provider_cospar?: string | null; name_check?: string | null } };
  groups: { key: string; label: string; fields: ProvField[] }[];
  conflicts: { group: string; field: string; label: string; values: { value: unknown; provider: string }[] }[];
  attribution: string[];
  model_assignment: null | { model_id: string; accuracy: 'exact' | 'representative' | 'generic'; note: string | null; assigned_at: string };
}
export interface ProviderStatus {
  key: string; name: string; state: 'connected' | 'configured' | 'not-configured' | 'error' | 'available';
  label: string; auth: string; last_success: string | null; last_dataset: string | null; last_error: string | null;
  next_allowed: string | null; categories: string[]; policy?: string | null; attribution?: string; has_records?: boolean;
}
