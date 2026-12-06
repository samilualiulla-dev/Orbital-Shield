export type Accuracy = 'exact' | 'representative' | 'generic';

export interface ModelDef {
  id: string;
  name: string;
  family: string;
  accuracy: Accuracy;
  kind: 'nasa' | 'procedural';
  asset: string;
  lod1: string | null;
  bytes: number;
  triangles: { lod0: number | null; lod1: number | null; source?: number | null };
  arrays: number;
  dims_m?: number[];
  size_m: number | null;
  size_ref: string | null;
  generation: string | null;
  note: string | null;
  references: string[];
  source: { name: string; url: string | null; license: string; file?: string };
  match: { norad?: number[]; name?: string; groups?: string[] };
  orientation: { euler_deg: [number, number, number] };
}

export interface Manifest {
  version: number;
  generated_at: string;
  frame: string;
  accuracy_levels: Record<Accuracy, string>;
  models: ModelDef[];
}

/** What the resolver needs to know about one object. */
export interface ObjectMeta {
  norad: number;
  name: string | null;
  objectType: string | null;      // SATCAT: PAYLOAD | ROCKET BODY | DEBRIS | UNKNOWN
  category: string;               // OrbitalShield category (payload-active, rocket-body, ...)
  regime: string | null;
  groups: string[];
  sizeM: number | null;           // largest dimension from ESA DISCOS
  shape: string | null;           // ESA DISCOS shape
  assigned: string | null;        // 'model_id|accuracy' set by an analyst
  synthetic: boolean;
}

export interface ResolvedModel {
  model: ModelDef;
  accuracy: Accuracy;
  reason: string;
  /** Largest physical dimension for Scientific Scale, with where it comes from. */
  sizeM: number | null;
  sizeSource: 'ESA DISCOS' | 'model reference (approximate)' | 'unknown';
}
