import { describe, expect, it } from 'vitest';
import {
  classifyPointInPolygon,
  classifyPointInRing,
  haversineDistanceKm,
  isInNewZealand,
  roundTo,
  zoneArea,
} from '@/lib/domain/geo';
import type { ZonePolygon } from '@/lib/domain/types';

const square = (minLat: number, minLon: number, maxLat: number, maxLon: number) => [
  { lat: minLat, lon: minLon },
  { lat: minLat, lon: maxLon },
  { lat: maxLat, lon: maxLon },
  { lat: maxLat, lon: minLon },
  { lat: minLat, lon: minLon },
];

describe('geospatial primitives', () => {
  const ring = square(0, 0, 1, 1);

  it('classifies inside, boundary and outside points', () => {
    expect(classifyPointInRing({ lat: 0.5, lon: 0.5 }, ring)).toBe('inside');
    expect(classifyPointInRing({ lat: 0.5, lon: 1 }, ring)).toBe('boundary');
    expect(classifyPointInRing({ lat: 0, lon: 0 }, ring)).toBe('boundary');
    expect(classifyPointInRing({ lat: 0.5, lon: 1.001 }, ring)).toBe('outside');
  });

  it('treats a hole boundary as part of the zone boundary', () => {
    const polygon: ZonePolygon = {
      outer: square(0, 0, 10, 10),
      holes: [square(4, 4, 6, 6)],
    };
    expect(classifyPointInPolygon({ lat: 5, lon: 5 }, polygon)).toBe('hole');
    expect(classifyPointInPolygon({ lat: 4, lon: 5 }, polygon)).toBe('inside');
    expect(classifyPointInPolygon({ lat: 11, lon: 5 }, polygon)).toBe('outside');
    expect(classifyPointInPolygon({ lat: 10, lon: 10 }, polygon)).toBe('inside');
  });

  it('subtracts holes from the area used for equal-priority tie-breaks', () => {
    const polygon: ZonePolygon = {
      outer: square(0, 0, 1, 1),
      holes: [square(0.4, 0.4, 0.6, 0.6)],
    };
    expect(zoneArea([polygon])).toBeCloseTo(0.96, 10);
    expect(zoneArea([{ outer: square(0, 0, 2, 1), holes: [] }])).toBeCloseTo(2, 10);
  });

  it('calculates great-circle distance in kilometres', () => {
    expect(haversineDistanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 0 })).toBe(0);
    expect(haversineDistanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111.195, 2);
    expect(
      haversineDistanceKm({ lat: -36.843387, lon: 174.766421 }, { lat: -36.8485, lon: 174.7633 }),
    ).toBeCloseTo(0.63, 1);
  });

  it('recognises New Zealand coordinates and rejects other places', () => {
    expect(isInNewZealand(-36.84, 174.76)).toBe(true);
    expect(isInNewZealand(-43.95, 170.0)).toBe(true);
    expect(isInNewZealand(-33.86, 151.2)).toBe(false);
    expect(isInNewZealand(36.84, 174.76)).toBe(false);
    expect(isInNewZealand(-36.84, 174.76)).toBe(true);
    expect(isInNewZealand(Number.NaN, 174.76)).toBe(false);
  });

  it('rounds consistently', () => {
    expect(roundTo(1.23456, 2)).toBe(1.23);
    expect(roundTo(1.235, 2)).toBe(1.24);
  });
});
