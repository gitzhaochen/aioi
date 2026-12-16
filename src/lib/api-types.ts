import type { AddressSuggestion } from './address-suggestions/types';
import type { LatLon, ZoneMatchStatus } from './domain/types';
import type { GeocodeCandidate } from './geocoding/types';

export type LocateOutcome =
  'MATCHED' | 'OUTSIDE' | 'MANUAL_REFERRAL' | 'ADDRESS_NOT_FOUND' | 'ADDRESS_AMBIGUOUS';

export type AddressResolutionStatus = 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND';

export interface LocateCandidate {
  address: string;
  location: LatLon;
  confidence: number;
}

export interface LocateRepairer {
  id: string;
  name: string;
  phone: string | null;
  location: LatLon;
  distanceKm: number;
  weeklyCapacity: number;
}

export interface LocateBody {
  outcome: LocateOutcome;
  address: {
    input: string;
    status: AddressResolutionStatus;
    matched: string | null;
    confidence: number;
    candidates?: LocateCandidate[];
  };
  location: LatLon | null;
  zone: {
    status: ZoneMatchStatus;
    id: string | null;
    name: string | null;
  } | null;
  repairers: LocateRepairer[];
}

export interface LocateResponse extends LocateBody {
  requestId: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
  requestId: string;
}

export interface HealthResponse {
  status: 'ok';
  requestId: string;
  version: string;
  time: string;
  data: {
    zones: number;
    repairers: number;
    issues: number;
    issuesBySeverity: { INFO: number; WARNING: number; ERROR: number };
    checksums: { zones: string; repairers: string };
  };
}

export interface AddressSuggestionsResponse {
  requestId: string;
  suggestions: AddressSuggestion[];
}

export interface LocateMeta {
  geocodeStatus: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND' | 'UNAVAILABLE';
  cacheHit: boolean;
  zoneId: string | null;
  repairerCount: number;
}

export type { GeocodeCandidate };
export type { AddressSuggestion };
