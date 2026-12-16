import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repairersCsv, serviceZonesGeoJson } from '@/generated/reference-data';
import { loadBundledDataset } from '@/lib/server/bundled-data';
import { loadTestDataset, testNow } from './helpers';

describe('bundled reference data', () => {
  it('is byte-for-byte in sync with the files in data/', () => {
    expect(serviceZonesGeoJson).toBe(
      readFileSync(path.resolve(process.cwd(), 'data', 'service_zones.geojson'), 'utf8'),
    );
    expect(repairersCsv).toBe(
      readFileSync(path.resolve(process.cwd(), 'data', 'repairers.csv'), 'utf8'),
    );
  });

  it('produces the same dataset as the file-backed loader', () => {
    expect(loadBundledDataset(testNow)).toEqual(loadTestDataset());
  });
});
