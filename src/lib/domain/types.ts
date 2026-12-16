export interface LatLon {
  lat: number;
  lon: number;
}

export interface ZonePolygon {
  /** Closed outer ring (first and last positions are identical). */
  outer: LatLon[];
  /** Closed hole rings. */
  holes: LatLon[][];
}

export interface ServiceZone {
  id: string;
  name: string;
  priority: number;
  active: boolean;
  validFrom: string | null;
  validTo: string | null;
  dateRangeValid: boolean;
  polygons: ZonePolygon[];
  /** Planar area in square degrees, holes excluded. Used only to compare specificity. */
  area: number;
  sourceIndex: number;
  notes?: string;
}

export type RepairerStatus = 'ACTIVE' | 'SUSPENDED' | 'UNKNOWN';

export interface Repairer {
  id: string;
  name: string;
  phone?: string | null;
  zoneIds: string[];
  location: LatLon | null;
  status: RepairerStatus;
  weeklyCapacity: number;
  sourceIndex: number;
}

export type IssueSeverity = 'INFO' | 'WARNING' | 'ERROR';

export interface DataIssue {
  code: string;
  severity: IssueSeverity;
  source: 'zones' | 'repairers';
  recordId?: string;
  field?: string;
  message: string;
  action: string;
}

export interface Dataset {
  zones: ServiceZone[];
  repairers: Repairer[];
  issues: DataIssue[];
  loadedAt: string;
  checksums: {
    zones: string;
    repairers: string;
  };
}

export type ZoneMatchStatus = 'MATCHED' | 'OUTSIDE' | 'MANUAL_REFERRAL';

/**
 * How equal-priority overlapping zones are resolved.
 * - area: smallest polygon area wins (the default, most local zone).
 * - zone-id: lexicographically smallest zone_id wins.
 * - document-order: first eligible zone in the supplied GeoJSON wins.
 */
export type ZoneTieBreak = 'area' | 'zone-id' | 'document-order';

export interface ZoneSelection {
  status: ZoneMatchStatus;
  zone: ServiceZone | null;
  /** Zones whose excluded interior ring contained the point. */
  holeZoneIds: string[];
}

export interface RankedRepairer {
  repairer: Repairer;
  distanceKm: number;
}
