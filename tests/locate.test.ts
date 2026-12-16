import { describe, expect, it } from 'vitest';
import { GeocoderUnavailableError } from '@/lib/domain/errors';
import { createLocateService } from '@/lib/domain/locate';
import type { GeocodeResult, Geocoder, ReverseGeocoder } from '@/lib/geocoding/types';
import { loadTestDataset, StaticGeocoder, testNow } from './helpers';

const dataset = loadTestDataset();

function serviceWith(result: GeocodeResult | Error | Geocoder, now = testNow) {
  const geocoder: Geocoder =
    result instanceof Error
      ? new StaticGeocoder(result)
      : 'geocode' in result
        ? result
        : new StaticGeocoder(result);
  return createLocateService({
    dataset,
    geocoder,
    tieBreak: 'area',
    now: () => now,
  });
}

function serviceWithReverse(reverse: ReverseGeocoder | undefined, now = testNow) {
  return createLocateService({
    dataset,
    geocoder: new StaticGeocoder({ status: 'NOT_FOUND' }),
    reverseGeocoder: reverse,
    tieBreak: 'area',
    now: () => now,
  });
}

const queen: GeocodeResult = {
  status: 'MATCHED',
  matchedAddress: '1 Queen Street, Auckland Central, Auckland',
  location: { lat: -36.843387, lon: 174.766421 },
  confidence: 1,
};

describe('locate service', () => {
  it('returns a matched zone and up to three nearest repairers', async () => {
    const result = await serviceWith(queen).locate(
      '1 Queen Street, Auckland Central, Auckland 1010',
    );
    expect(result.body.outcome).toBe('MATCHED');
    expect(result.body.address).toMatchObject({
      input: '1 Queen Street, Auckland Central, Auckland 1010',
      status: 'MATCHED',
      matched: '1 Queen Street, Auckland Central, Auckland',
      confidence: 1,
    });
    expect(result.body.location).toEqual({ lat: -36.843387, lon: 174.766421 });
    expect(result.body.zone).toEqual({ status: 'MATCHED', id: 'CEN', name: 'Central Auckland' });
    expect(result.body.repairers.map((repairer) => repairer.id)).toEqual(['R005', 'R008', 'R006']);
    expect(result.body.repairers[0]).toEqual({
      id: 'R005',
      name: 'Queen St Motor Body',
      phone: '+64 9 000 0105',
      location: { lat: -36.8485, lon: 174.7633 },
      distanceKm: 0.63,
      weeklyCapacity: 6,
    });
    expect(result.meta).toEqual({
      geocodeStatus: 'MATCHED',
      cacheHit: false,
      zoneId: 'CEN',
      repairerCount: 3,
    });
  });

  it('returns OUTSIDE for a located address outside all active zones', async () => {
    const outside: GeocodeResult = {
      status: 'MATCHED',
      matchedAddress: '1 Queen Street, Waihi',
      location: { lat: -37.387936, lon: 175.829353 },
      confidence: 1,
    };
    const result = await serviceWith(outside).locate('1 Queen Street, Waihi');
    expect(result.body.outcome).toBe('OUTSIDE');
    expect(result.body.zone).toEqual({ status: 'OUTSIDE', id: null, name: null });
    expect(result.body.repairers).toEqual([]);
    expect(result.body.location).toEqual({ lat: -37.387936, lon: 175.829353 });
  });

  it('returns MANUAL_REFERRAL for an excluded interior ring', async () => {
    const inHole: GeocodeResult = {
      status: 'MATCHED',
      matchedAddress: 'Excluded precinct',
      location: { lat: -36.86, lon: 174.775 },
      confidence: 1,
    };
    const result = await serviceWith(inHole).locate('Excluded precinct');
    expect(result.body.outcome).toBe('MANUAL_REFERRAL');
    expect(result.body.zone).toEqual({ status: 'MANUAL_REFERRAL', id: null, name: null });
    expect(result.body.repairers).toEqual([]);
    expect(result.meta.zoneId).toBeNull();
  });

  it('maps not-found geocoding to ADDRESS_NOT_FOUND', async () => {
    const result = await serviceWith({ status: 'NOT_FOUND' }).locate('Nowhere');
    expect(result.body.outcome).toBe('ADDRESS_NOT_FOUND');
    expect(result.body.address).toMatchObject({
      status: 'NOT_FOUND',
      matched: null,
      confidence: 0,
    });
    expect(result.body.location).toBeNull();
    expect(result.body.zone).toBeNull();
    expect(result.body.repairers).toEqual([]);
  });

  it('returns AMBIGUOUS with candidates and never guesses a location', async () => {
    const result = await serviceWith({
      status: 'AMBIGUOUS',
      candidates: [
        {
          address: '1 Queen Street, Auckland Central, Auckland',
          location: { lat: -36.843387, lon: 174.766421 },
          confidence: 0.9,
        },
        {
          address: '1 Queen Street, Northcote Point, Auckland',
          location: { lat: -36.826233, lon: 174.747937 },
          confidence: 0.8,
        },
      ],
    }).locate('1 Queen Street, Auckland');
    expect(result.body.outcome).toBe('ADDRESS_AMBIGUOUS');
    expect(result.body.address).toMatchObject({
      status: 'AMBIGUOUS',
      matched: null,
      confidence: 0.9,
    });
    expect(result.body.address.candidates).toHaveLength(2);
    expect(result.body.location).toBeNull();
    expect(result.body.zone).toBeNull();
  });

  it('treats an empty ambiguous result as not found', async () => {
    const result = await serviceWith({ status: 'AMBIGUOUS', candidates: [] }).locate('Nowhere');
    expect(result.body.outcome).toBe('ADDRESS_NOT_FOUND');
  });

  it('uses the New Zealand calendar date for zone validity', async () => {
    const oldNsOnly: GeocodeResult = {
      status: 'MATCHED',
      matchedAddress: 'Old North Shore address',
      location: { lat: -36.83, lon: 174.7 },
      confidence: 1,
    };
    const still30June = await serviceWith(oldNsOnly, new Date('2025-06-30T11:30:00Z')).locate(
      'Old North Shore address',
    );
    expect(still30June.body.zone?.id).toBe('NS');

    const firstJulyNz = await serviceWith(oldNsOnly, new Date('2025-06-30T12:30:00Z')).locate(
      'Old North Shore address',
    );
    expect(firstJulyNz.body.outcome).toBe('OUTSIDE');
  });

  it('passes through cache-hit metadata', async () => {
    const result = await serviceWith({ ...queen, cacheHit: true }).locate(
      '1 Queen Street, Auckland Central, Auckland',
    );
    expect(result.meta.cacheHit).toBe(true);
  });

  it('propagates geocoder unavailability', async () => {
    await expect(
      serviceWith(new GeocoderUnavailableError()).locate('1 Queen Street, Auckland'),
    ).rejects.toBeInstanceOf(GeocoderUnavailableError);
  });

  it('limits ambiguous candidate lists and rounds output', async () => {
    const candidates = Array.from({ length: 8 }, (_, index) => ({
      address: `${index + 1} Test Street, Auckland`,
      location: { lat: -36.84 + index * 0.00123456, lon: 174.76 + index * 0.00012345 },
      confidence: 0.9,
    }));
    const result = await serviceWith({ status: 'AMBIGUOUS', candidates }).locate('Test Street');
    expect(result.body.address.candidates).toHaveLength(5);
    expect(result.body.address.candidates?.[0]?.location).toEqual({
      lat: -36.84,
      lon: 174.76,
    });
  });

  it('locates exact current-location coordinates and uses the reverse address for display', async () => {
    const reverse: ReverseGeocoder = {
      reverseGeocode: async () => '1 Queen Street, Auckland Central, Auckland',
    };
    const result = await serviceWithReverse(reverse).locateAt({
      lat: -36.843387,
      lon: 174.766421,
    });

    expect(result.body.outcome).toBe('MATCHED');
    expect(result.body.address).toEqual({
      input: 'Current location',
      status: 'MATCHED',
      matched: '1 Queen Street, Auckland Central, Auckland',
      confidence: 1,
    });
    expect(result.body.location).toEqual({ lat: -36.843387, lon: 174.766421 });
    expect(result.body.zone).toEqual({ status: 'MATCHED', id: 'CEN', name: 'Central Auckland' });
    expect(result.body.repairers.map((repairer) => repairer.id)).toEqual(['R005', 'R008', 'R006']);
  });

  it('still matches current-location coordinates if reverse geocoding fails', async () => {
    const reverse: ReverseGeocoder = {
      reverseGeocode: async () => {
        throw new GeocoderUnavailableError();
      },
    };
    const result = await serviceWithReverse(reverse).locateAt({
      lat: -36.843387,
      lon: 174.766421,
    });
    expect(result.body.outcome).toBe('MATCHED');
    expect(result.body.address.matched).toBe('Current location');
    expect(result.body.zone?.id).toBe('CEN');
    expect(result.body.repairers).toHaveLength(3);
  });
});
