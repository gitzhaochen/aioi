import type { LocateBody, LocateCandidate, LocateMeta, LocateOutcome } from '../api-types';
import type { Geocoder } from '../geocoding/types';
import { nzDateString } from './dates';
import { rankRepairers } from './repairers';
import { roundTo } from './geo';
import { selectZone } from './zones';
import type { Dataset, ZoneTieBreak } from './types';

export interface LocateServiceOptions {
  dataset: Dataset;
  geocoder: Geocoder;
  tieBreak: ZoneTieBreak;
  now?: () => Date;
}

export interface LocateResult {
  body: LocateBody;
  meta: LocateMeta;
}

export interface LocateService {
  locate(input: string): Promise<LocateResult>;
}

const roundLocation = (location: { lat: number; lon: number }): { lat: number; lon: number } => ({
  lat: roundTo(location.lat, 6),
  lon: roundTo(location.lon, 6),
});

export function createLocateService(options: LocateServiceOptions): LocateService {
  const now = options.now ?? (() => new Date());
  const { dataset, geocoder, tieBreak } = options;

  return {
    async locate(input: string): Promise<LocateResult> {
      const geocoded = await geocoder.geocode(input);
      const cacheHit = geocoded.cacheHit ?? false;

      if (geocoded.status === 'NOT_FOUND') {
        return {
          body: {
            outcome: 'ADDRESS_NOT_FOUND',
            address: {
              input,
              status: 'NOT_FOUND',
              matched: null,
              confidence: 0,
            },
            location: null,
            zone: null,
            repairers: [],
          },
          meta: {
            geocodeStatus: 'NOT_FOUND',
            cacheHit,
            zoneId: null,
            repairerCount: 0,
          },
        };
      }

      if (geocoded.status === 'AMBIGUOUS') {
        const candidates: LocateCandidate[] = geocoded.candidates.slice(0, 5).map((candidate) => ({
          address: candidate.address,
          location: roundLocation(candidate.location),
          confidence: roundTo(candidate.confidence, 3),
        }));
        if (candidates.length === 0) {
          return {
            body: {
              outcome: 'ADDRESS_NOT_FOUND',
              address: {
                input,
                status: 'NOT_FOUND',
                matched: null,
                confidence: 0,
              },
              location: null,
              zone: null,
              repairers: [],
            },
            meta: {
              geocodeStatus: 'NOT_FOUND',
              cacheHit,
              zoneId: null,
              repairerCount: 0,
            },
          };
        }
        return {
          body: {
            outcome: 'ADDRESS_AMBIGUOUS',
            address: {
              input,
              status: 'AMBIGUOUS',
              matched: null,
              confidence: roundTo(candidates[0]!.confidence, 3),
              candidates,
            },
            location: null,
            zone: null,
            repairers: [],
          },
          meta: {
            geocodeStatus: 'AMBIGUOUS',
            cacheHit,
            zoneId: null,
            repairerCount: 0,
          },
        };
      }

      const selection = selectZone(dataset.zones, geocoded.location, nzDateString(now()), tieBreak);
      const outcome: LocateOutcome = selection.status;
      const repairers =
        selection.status === 'MATCHED' && selection.zone
          ? rankRepairers(dataset.repairers, selection.zone.id, geocoded.location, 3)
          : [];

      return {
        body: {
          outcome,
          address: {
            input,
            status: 'MATCHED',
            matched: geocoded.matchedAddress,
            confidence: roundTo(geocoded.confidence, 3),
          },
          location: roundLocation(geocoded.location),
          zone: {
            status: selection.status,
            id: selection.zone?.id ?? null,
            name: selection.zone?.name ?? null,
          },
          repairers: repairers.map(({ repairer, distanceKm }) => ({
            id: repairer.id,
            name: repairer.name,
            distanceKm: roundTo(distanceKm, 2),
          })),
        },
        meta: {
          geocodeStatus: 'MATCHED',
          cacheHit,
          zoneId: selection.zone?.id ?? null,
          repairerCount: repairers.length,
        },
      };
    },
  };
}
