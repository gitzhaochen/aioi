import type { LatLon } from '../domain/types';

export interface GeocodeCandidate {
  address: string;
  location: LatLon;
  confidence: number;
  addressId?: number;
}

export type GeocodeResult =
  | {
      status: 'MATCHED';
      matchedAddress: string;
      location: LatLon;
      confidence: number;
      addressId?: number;
      cacheHit?: boolean;
    }
  | {
      status: 'AMBIGUOUS';
      candidates: GeocodeCandidate[];
      cacheHit?: boolean;
    }
  | {
      status: 'NOT_FOUND';
      cacheHit?: boolean;
    };

export interface Geocoder {
  geocode(address: string): Promise<GeocodeResult>;
}
