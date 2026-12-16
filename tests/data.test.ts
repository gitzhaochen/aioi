import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isZoneEligible } from '@/lib/domain/zones';
import { loadTestDataset } from './helpers';

const dataset = loadTestDataset();
const issue = (code: string, recordId?: string) =>
  dataset.issues.find(
    (item) => item.code === code && (recordId === undefined || item.recordId === recordId),
  );

describe('supplied reference data', () => {
  it('loads every zone version and repairer without fatal errors', () => {
    expect(dataset.zones).toHaveLength(8);
    expect(dataset.repairers).toHaveLength(25);
    expect(dataset.issues.filter((item) => item.severity === 'ERROR')).toEqual([]);
  });

  it('reports the known data-quality issues with deterministic handling', () => {
    const expected: Array<[string, string?]> = [
      ['DUPLICATE_REPAIRER_ID', 'R007'],
      ['MISSING_REPAIRER_COORDINATES', 'R013'],
      ['REPAIRER_COORDINATES_SWAPPED', 'R017'],
      ['REPAIRER_LATITUDE_SIGN_CORRECTED', 'R008'],
      ['UNKNOWN_ZONE_REFERENCE', 'R025'],
      ['INACTIVE_ZONE_REFERENCE', 'R024'],
      ['UNSAFE_REPAIRER_NAME', 'R014'],
      ['ZONE_COORDINATES_SWAPPED', 'STH'],
      ['ZONE_RING_NOT_CLOSED', 'EST'],
      ['REPAIRER_STATUS_NORMALIZED', 'R003'],
      ['REPAIRER_STATUS_NORMALIZED', 'R010'],
      ['ZONE_INACTIVE', 'RDN'],
    ];
    for (const [code, recordId] of expected) {
      expect(issue(code, recordId), `${code} ${recordId ?? ''}`).toBeDefined();
    }
    expect(dataset.issues).toHaveLength(12);
  });

  it('normalises the two NS versions and validates them by date', () => {
    const nsVersions = dataset.zones.filter((zone) => zone.id === 'NS');
    expect(nsVersions).toHaveLength(2);
    const current = nsVersions.find((zone) => zone.validFrom === '2025-07-01');
    const old = nsVersions.find((zone) => zone.validTo === '2025-06-30');
    expect(current).toBeDefined();
    expect(old).toBeDefined();
    expect(isZoneEligible(current!, '2026-12-16')).toBe(true);
    expect(isZoneEligible(old!, '2026-12-16')).toBe(false);
    expect(isZoneEligible(old!, '2025-06-30')).toBe(true);
    expect(isZoneEligible(old!, '2025-07-01')).toBe(false);
  });

  it('keeps the CEN interior ring as a hole', () => {
    const cen = dataset.zones.find((zone) => zone.id === 'CEN');
    expect(cen?.polygons).toHaveLength(1);
    expect(cen?.polygons[0]?.holes).toHaveLength(1);
    expect(cen?.polygons[0]?.outer[0]).toEqual(cen?.polygons[0]?.outer.at(-1));
  });

  it('repairs coordinate order and closes rings deterministically', () => {
    const sth = dataset.zones.find((zone) => zone.id === 'STH' && zone.validFrom === '2024-01-01');
    expect(sth?.polygons[0]?.outer[0]).toEqual({ lat: -36.95, lon: 174.74 });
    expect(sth?.polygons[0]?.outer.at(-1)).toEqual(sth?.polygons[0]?.outer[0]);

    const est = dataset.zones.find((zone) => zone.id === 'EST');
    expect(est?.polygons[0]?.outer[0]).toEqual(est?.polygons[0]?.outer.at(-1));
  });

  it('applies the documented repairer cleaning rules', () => {
    const byId = new Map(dataset.repairers.map((repairer) => [repairer.id, repairer]));
    expect(byId.get('R007')).toMatchObject({
      name: 'Mt Eden Collision',
      weeklyCapacity: 9,
    });
    expect(byId.get('R017')?.location).toEqual({ lat: -36.97, lon: 174.845 });
    expect(byId.get('R008')?.location).toEqual({ lat: -36.853, lon: 174.745 });
    expect(byId.get('R013')?.location).toBeNull();
    expect(byId.get('R014')?.name).toBe('Westgate Collision');
    expect(byId.get('R003')?.status).toBe('ACTIVE');
    expect(byId.get('R010')?.status).toBe('ACTIVE');
    expect(byId.get('R005')?.phone).toBe('+64 9 000 0105');
    expect(byId.get('R010')?.zoneIds).toEqual(['CEN', 'WST']);
    expect(byId.get('R024')?.zoneIds).toEqual(['RDN']);
    expect(byId.get('R025')?.zoneIds).toEqual(['CBD']);
  });

  it('leaves the committed data copies untouched', () => {
    const originalDir = path.join(process.cwd(), 'docs', 'Home Task Data Pack');
    if (!existsSync(originalDir)) return;
    expect(readFileSync(path.join(process.cwd(), 'data', 'repairers.csv'))).toEqual(
      readFileSync(path.join(originalDir, 'repairers.csv')),
    );
    expect(readFileSync(path.join(process.cwd(), 'data', 'service_zones.geojson'))).toEqual(
      readFileSync(path.join(originalDir, 'service_zones.geojson')),
    );
  });
});
