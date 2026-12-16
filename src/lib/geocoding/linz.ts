import { haversineDistanceKm, isInNewZealand } from '../domain/geo';
import { GeocoderUnavailableError } from '../domain/errors';
import {
  compactAddressTokens,
  normalizeAddress,
  sqlLiteral,
  tokenSimilarity,
  type NormalizedAddress,
} from './normalize';
import type { GeocodeCandidate, GeocodeResult, Geocoder, ReverseGeocoder } from './types';
import type { LatLon } from '../domain/types';

export const DEFAULT_LINZ_QUERY_URL =
  'https://services.arcgis.com/xdsHIIxuCWByZiCB/ArcGIS/rest/services/LINZ_NZ_Addresses/FeatureServer/0/query';

const DEFAULT_TIMEOUT_MS = 3500;
const MAX_RESULT_RECORDS = 20;
const MAX_CANDIDATES = 5;
const REVERSE_SEARCH_METERS = 100;

interface ArcGisFeature {
  attributes?: {
    address_id?: number;
    full_address?: string;
    address_lifecycle?: string;
  };
  geometry?: {
    x?: number;
    y?: number;
  };
}

interface ArcGisResponse {
  features?: ArcGisFeature[];
  error?: { code?: number; message?: string };
}

interface RawCandidate {
  address: string;
  location: { lat: number; lon: number };
  addressId?: number;
}

export interface LinzGeocoderOptions {
  queryUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function candidateKey(candidate: RawCandidate): string {
  return `${candidate.address}|${candidate.location.lat.toFixed(6)}|${candidate.location.lon.toFixed(6)}`;
}

export class LinzGeocoder implements Geocoder, ReverseGeocoder {
  private readonly queryUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: LinzGeocoderOptions = {}) {
    this.queryUrl = options.queryUrl ?? DEFAULT_LINZ_QUERY_URL;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async geocode(address: string): Promise<GeocodeResult> {
    const normalized = normalizeAddress(address);
    if (normalized.compact.length === 0) return { status: 'NOT_FOUND' };

    let candidates = await this.search(
      `full_address_ascii = ${sqlLiteral(normalized.ascii)}`,
      MAX_RESULT_RECORDS,
    );
    if (candidates.length === 0) {
      candidates = await this.searchFallback(normalized);
    }
    if (normalized.additionalTokens.length > 0) {
      // If the caller supplied a suburb/city, never offer a candidate from an
      // unrelated town just because the street line matched.
      candidates = candidates.filter((candidate) => {
        const compact = compactAddressTokens(candidate.address).join(' ');
        return normalized.additionalTokens.every((token) => compact.includes(token));
      });
    }
    if (candidates.length === 0) return { status: 'NOT_FOUND' };

    return this.resolve(normalized, candidates);
  }

  async reverseGeocode(location: LatLon): Promise<string | null> {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      distance: String(REVERSE_SEARCH_METERS),
      units: 'esriSRUnit_Meter',
      outFields: 'address_id,full_address',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
      resultRecordCount: String(MAX_RESULT_RECORDS),
    });
    const features = await this.fetchFeatures(params);

    let nearest: { address: string; distanceKm: number } | null = null;
    for (const feature of features) {
      const candidate = this.candidateFromFeature(feature);
      if (!candidate) continue;
      const distanceKm = haversineDistanceKm(location, candidate.location);
      if (nearest === null || distanceKm < nearest.distanceKm) {
        nearest = { address: candidate.address, distanceKm };
      }
    }
    return nearest?.address ?? null;
  }

  private async searchFallback(normalized: NormalizedAddress): Promise<RawCandidate[]> {
    if (normalized.prefix.length === 0) return [];

    const prefixClause = `full_address_ascii LIKE ${sqlLiteral(`${normalized.prefix}%`)}`;
    const filters = normalized.additionalTokens.map(
      (token) => `full_address_ascii LIKE ${sqlLiteral(`%${token}%`)}`,
    );

    if (filters.length > 0) {
      // Every candidate must later contain these tokens anyway, so a broad
      // prefix-only retry cannot add a valid result.
      return this.search([prefixClause, ...filters].join(' AND '), MAX_RESULT_RECORDS);
    }
    return this.search(prefixClause, MAX_RESULT_RECORDS);
  }

  private async search(where: string, limit: number): Promise<RawCandidate[]> {
    const params = new URLSearchParams({
      where,
      outFields: 'address_id,full_address',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
      resultRecordCount: String(limit),
    });
    const features = await this.fetchFeatures(params);
    const unique = new Map<string, RawCandidate>();
    for (const feature of features) {
      const candidate = this.candidateFromFeature(feature);
      if (candidate) unique.set(candidateKey(candidate), candidate);
    }
    return [...unique.values()];
  }

  private async fetchFeatures(params: URLSearchParams): Promise<ArcGisFeature[]> {
    const url = `${this.queryUrl}?${params.toString()}`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'claim-location-service/0.1',
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new GeocoderUnavailableError();
    }

    if (!response.ok) {
      throw new GeocoderUnavailableError();
    }

    let body: ArcGisResponse;
    try {
      body = (await response.json()) as ArcGisResponse;
    } catch {
      throw new GeocoderUnavailableError();
    }
    if (body.error) {
      throw new GeocoderUnavailableError();
    }
    return body.features ?? [];
  }

  private candidateFromFeature(feature: ArcGisFeature): RawCandidate | null {
    const addressText = feature.attributes?.full_address;
    const x = feature.geometry?.x;
    const y = feature.geometry?.y;
    if (typeof addressText !== 'string' || addressText.trim().length === 0) return null;
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    if (!isInNewZealand(y, x)) return null;
    return {
      address: addressText.trim(),
      location: { lat: y, lon: x },
      addressId: feature.attributes?.address_id,
    };
  }

  private resolve(normalized: NormalizedAddress, candidates: RawCandidate[]): GeocodeResult {
    const inputTokens = compactAddressTokens(normalized.compact);
    const scored: GeocodeCandidate[] = candidates.map((candidate) => {
      const compact = compactAddressTokens(candidate.address).join(' ');
      const exact = compact === normalized.compact;
      const confidence = exact
        ? 1
        : Math.min(0.99, tokenSimilarity(inputTokens, compact.split(' ')));
      return {
        address: candidate.address,
        location: candidate.location,
        confidence: Number(confidence.toFixed(3)),
        addressId: candidate.addressId,
      };
    });

    const exactMatches = scored.filter((candidate) => candidate.confidence === 1);
    if (exactMatches.length === 1) {
      const match = exactMatches[0]!;
      return {
        status: 'MATCHED',
        matchedAddress: match.address,
        location: match.location,
        confidence: 1,
        addressId: match.addressId,
      };
    }

    if (exactMatches.length > 1) {
      // Multiple records can legitimately carry the same formatted address.
      // Do not choose one silently.
      return { status: 'AMBIGUOUS', candidates: exactMatches.slice(0, MAX_CANDIDATES) };
    }

    scored.sort((a, b) => {
      if (a.confidence !== b.confidence) return b.confidence - a.confidence;
      return a.address < b.address ? -1 : a.address > b.address ? 1 : 0;
    });
    return { status: 'AMBIGUOUS', candidates: scored.slice(0, MAX_CANDIDATES) };
  }
}
