import { describe, expect, it } from 'vitest';
import { rankRepairers } from '@/lib/domain/repairers';
import type { Repairer } from '@/lib/domain/types';
import { loadTestDataset } from './helpers';

const dataset = loadTestDataset();

function syntheticRepairer(
  id: string,
  weeklyCapacity: number,
  overrides: Partial<Repairer> = {},
): Repairer {
  return {
    id,
    name: id,
    zoneIds: ['Z'],
    location: { lat: 0, lon: 0 },
    status: 'ACTIVE',
    weeklyCapacity,
    sourceIndex: 0,
    ...overrides,
  };
}

describe('repairer ranking', () => {
  it('recommends the nearest three active repairers for the winning zone', () => {
    const results = rankRepairers(
      dataset.repairers,
      'CEN',
      { lat: -36.843387, lon: 174.766421 },
      3,
    );
    expect(results.map(({ repairer }) => repairer.id)).toEqual(['R005', 'R008', 'R006']);
    expect(results[0]!.distanceKm).toBeLessThan(results[1]!.distanceKm);
    expect(results[1]!.distanceKm).toBeLessThan(results[2]!.distanceKm);
    expect(results[0]!.repairer.name).toBe('Queen St Motor Body');
  });

  it('excludes suspended, missing-coordinate and non-servicing repairers', () => {
    const ns = rankRepairers(dataset.repairers, 'NS', { lat: -36.788, lon: 174.772 });
    expect(ns.map(({ repairer }) => repairer.id)).toEqual(['R001', 'R003', 'R002']);
    expect(ns.some(({ repairer }) => repairer.id === 'R004')).toBe(false);

    const wst = rankRepairers(dataset.repairers, 'WST', { lat: -36.879, lon: 174.631 });
    expect(wst.map(({ repairer }) => repairer.id)).toEqual(['R011', 'R012', 'R010']);
    expect(wst.some(({ repairer }) => repairer.id === 'R013')).toBe(false);
    expect(wst[0]!.distanceKm).toBeCloseTo(0, 6);

    const est = rankRepairers(dataset.repairers, 'EST', { lat: -36.894, lon: 174.93 });
    expect(est.map(({ repairer }) => repairer.id)).toEqual(['R020', 'R019']);
    expect(est.some(({ repairer }) => repairer.id === 'R021')).toBe(false);
  });

  it('caps results at three and respects a smaller limit', () => {
    const all = rankRepairers(dataset.repairers, 'CEN', { lat: -36.843387, lon: 174.766421 }, 20);
    expect(all).toHaveLength(6);
    expect(
      rankRepairers(dataset.repairers, 'CEN', { lat: -36.843387, lon: 174.766421 }, 2),
    ).toHaveLength(2);
    expect(
      rankRepairers(dataset.repairers, 'CEN', { lat: -36.843387, lon: 174.766421 }, 3),
    ).toHaveLength(3);
  });

  it('breaks distance ties by higher weekly capacity, then repairer id', () => {
    const sameLocation = { lat: 0, lon: 0 };
    const results = rankRepairers(
      [
        syntheticRepairer('B', 5, { location: sameLocation }),
        syntheticRepairer('A', 10, { location: sameLocation }),
        syntheticRepairer('C', 10, { location: sameLocation }),
        syntheticRepairer('D', 7, { location: sameLocation }),
      ],
      'Z',
      { lat: 0, lon: 0 },
    );
    expect(results.map(({ repairer }) => repairer.id)).toEqual(['A', 'C', 'D']);
  });

  it('only recommends ACTIVE repairers with a usable location', () => {
    const results = rankRepairers(
      [
        syntheticRepairer('ACTIVE', 1),
        syntheticRepairer('SUSPENDED', 99, { status: 'SUSPENDED' }),
        syntheticRepairer('UNKNOWN', 99, { status: 'UNKNOWN' }),
        syntheticRepairer('NOLOCATION', 99, { location: null }),
        syntheticRepairer('WRONGZONE', 99, { zoneIds: ['OTHER'] }),
      ],
      'Z',
      { lat: 0, lon: 0 },
    );
    expect(results.map(({ repairer }) => repairer.id)).toEqual(['ACTIVE']);
  });
});
