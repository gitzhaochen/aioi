import { describe, expect, it } from 'vitest';
import { classifyPointInZone, zoneArea } from '@/lib/domain/geo';
import { nzDateString } from '@/lib/domain/dates';
import { isZoneEligible, selectZone } from '@/lib/domain/zones';
import type { ServiceZone } from '@/lib/domain/types';
import { loadTestDataset } from './helpers';

const dataset = loadTestDataset();
const zone = (id: string, validFrom?: string) =>
  dataset.zones.find(
    (candidate) =>
      candidate.id === id && (validFrom === undefined || candidate.validFrom === validFrom),
  )!;

const pointInCen = { lat: -36.843387, lon: 174.766421 };
const holePoint = { lat: -36.86, lon: 174.775 };
const holeBoundaryPoint = { lat: -36.86, lon: 174.77 };

function syntheticZone(
  id: string,
  priority: number,
  area: number,
  sourceIndex: number,
): ServiceZone {
  return {
    id,
    name: id,
    priority,
    active: true,
    validFrom: '2020-01-01',
    validTo: null,
    dateRangeValid: true,
    polygons: [
      {
        outer: [
          { lat: 0, lon: 0 },
          { lat: 0, lon: 1 },
          { lat: 1, lon: 1 },
          { lat: 1, lon: 0 },
          { lat: 0, lon: 0 },
        ],
        holes: [],
      },
    ],
    area,
    sourceIndex,
  };
}

describe('zone eligibility and selection', () => {
  it('matches a normal address in Central Auckland', () => {
    const result = selectZone(dataset.zones, pointInCen, '2026-12-16', 'area');
    expect(result.status).toBe('MATCHED');
    expect(result.zone?.id).toBe('CEN');
  });

  it('returns MANUAL_REFERRAL for a point in the CEN hole and no other zone', () => {
    const result = selectZone(dataset.zones, holePoint, '2026-12-16', 'area');
    expect(result.status).toBe('MANUAL_REFERRAL');
    expect(result.zone).toBeNull();
    expect(result.holeZoneIds).toEqual(['CEN']);
  });

  it('treats points on outer and hole boundaries as inside the zone', () => {
    expect(selectZone(dataset.zones, holeBoundaryPoint, '2026-12-16', 'area').zone?.id).toBe('CEN');
    expect(
      selectZone(dataset.zones, { lat: -36.835, lon: 174.75 }, '2026-12-16', 'area').zone?.id,
    ).toBe('CEN');
    expect(
      selectZone(dataset.zones, { lat: -36.835, lon: 174.75 }, '2026-12-16', 'area').status,
    ).toBe('MATCHED');
  });

  it('does not count an inactive zone', () => {
    const result = selectZone(dataset.zones, { lat: -36.5, lon: 174.6 }, '2026-12-16', 'area');
    expect(result.status).toBe('OUTSIDE');
    expect(result.zone).toBeNull();
  });

  it('handles MultiPolygon zones', () => {
    expect(
      selectZone(dataset.zones, { lat: -36.786, lon: 175.008 }, '2026-12-16', 'area').zone?.id,
    ).toBe('GLF');
    expect(
      selectZone(dataset.zones, { lat: -36.309, lon: 175.48 }, '2026-12-16', 'area').zone?.id,
    ).toBe('GLF');
  });

  it('uses the repaired STH and closed EST geometries', () => {
    expect(
      selectZone(dataset.zones, { lat: -36.993, lon: 174.88 }, '2026-12-16', 'area').zone?.id,
    ).toBe('STH');
    expect(
      selectZone(dataset.zones, { lat: -36.9, lon: 174.93 }, '2026-12-16', 'area').zone?.id,
    ).toBe('EST');
  });

  it('prefers the lower priority number where real zones overlap', () => {
    const overlap = { lat: -36.955, lon: 174.905 };
    const sth = zone('STH');
    const est = zone('EST');
    expect(classifyPointInZone(sth, overlap)).toBe('inside');
    expect(classifyPointInZone(est, overlap)).toBe('inside');
    expect(selectZone(dataset.zones, overlap, '2026-12-16', 'area').zone?.id).toBe('STH');
  });

  it('uses the area rule for equal-priority overlap and reports both candidates', () => {
    const overlap = { lat: -36.88, lon: 174.695 };
    expect(classifyPointInZone(zone('CEN'), overlap)).toBe('inside');
    expect(classifyPointInZone(zone('WST'), overlap)).toBe('inside');
    expect(selectZone(dataset.zones, overlap, '2026-12-16', 'area').zone?.id).toBe('CEN');
    expect(selectZone(dataset.zones, overlap, '2026-12-16', 'zone-id').zone?.id).toBe('CEN');
  });

  it('honours all three configurable equal-priority tie-breaks', () => {
    const overlappingPoint = { lat: 0.5, lon: 0.5 };
    const a = syntheticZone('ZZ', 1, 5, 0);
    const b = syntheticZone('AA', 1, 1, 1);
    const zones = [a, b];
    expect(selectZone(zones, overlappingPoint, '2026-12-16', 'area').zone?.id).toBe('AA');
    expect(selectZone(zones, overlappingPoint, '2026-12-16', 'zone-id').zone?.id).toBe('AA');
    expect(selectZone(zones, overlappingPoint, '2026-12-16', 'document-order').zone?.id).toBe('ZZ');
  });

  it('prefers lower priority over any tie-break', () => {
    const overlappingPoint = { lat: 0.5, lon: 0.5 };
    const high = syntheticZone('HI', 2, 1, 0);
    const low = syntheticZone('LO', 1, 10, 1);
    expect(selectZone([high, low], overlappingPoint, '2026-12-16', 'document-order').zone?.id).toBe(
      'LO',
    );
  });

  it('uses the dated NS versions and excludes the old boundary from 1 July 2025', () => {
    const oldBoundaryPoint = { lat: -36.83, lon: 174.7 };
    expect(selectZone(dataset.zones, oldBoundaryPoint, '2025-06-30', 'area').zone?.id).toBe('NS');
    expect(selectZone(dataset.zones, oldBoundaryPoint, '2025-06-30', 'area').zone?.validFrom).toBe(
      '2024-01-01',
    );
    expect(selectZone(dataset.zones, oldBoundaryPoint, '2025-07-01', 'area').status).toBe(
      'OUTSIDE',
    );
    expect(selectZone(dataset.zones, oldBoundaryPoint, '2026-12-16', 'area').status).toBe(
      'OUTSIDE',
    );
  });

  it('accepts valid_from and valid_to dates inclusively', () => {
    expect(
      isZoneEligible(
        { ...syntheticZone('X', 1, 1, 0), validFrom: '2026-12-16', validTo: '2026-12-16' },
        '2026-12-16',
      ),
    ).toBe(true);
    expect(
      isZoneEligible({ ...syntheticZone('X', 1, 1, 0), validFrom: '2026-12-17' }, '2026-12-16'),
    ).toBe(false);
    expect(
      isZoneEligible({ ...syntheticZone('X', 1, 1, 0), validTo: '2026-12-15' }, '2026-12-16'),
    ).toBe(false);
    expect(
      isZoneEligible({ ...syntheticZone('X', 1, 1, 0), dateRangeValid: false }, '2026-12-16'),
    ).toBe(false);
  });

  it('computes the calendar date in New Zealand time, including DST', () => {
    expect(nzDateString(new Date('2026-12-16T10:30:00Z'))).toBe('2026-12-16');
    expect(nzDateString(new Date('2026-12-16T11:30:00Z'))).toBe('2026-12-17');
    expect(nzDateString(new Date('2026-06-15T11:30:00Z'))).toBe('2026-06-15');
    expect(nzDateString(new Date('2026-06-15T12:30:00Z'))).toBe('2026-06-16');
  });
});

describe('zone tie-break helper properties', () => {
  it('keeps area consistent with the stored geometry for real zones', () => {
    for (const candidate of dataset.zones) {
      expect(candidate.area).toBeCloseTo(zoneArea(candidate.polygons), 10);
    }
  });
});
