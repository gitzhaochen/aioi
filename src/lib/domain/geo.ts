import type { LatLon, ServiceZone, ZonePolygon } from './types';

const EARTH_RADIUS_KM = 6371.0088;
const EPSILON = 1e-10;

/**
 * Broad New Zealand bounding boxes (mainland and Chatham Islands), used to
 * detect swapped or sign-flipped coordinates in the supplied data. The data
 * pack is all in the Auckland region, so the box is deliberately generous.
 */
export function isInNewZealand(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -48 || lat > -28) return false;
  return (lon >= 165 && lon <= 180) || (lon >= -180 && lon <= -175);
}

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Drops the repeated closing position, if present. */
export function uniqueRing(ring: LatLon[]): LatLon[] {
  if (ring.length > 1) {
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (first.lat === last.lat && first.lon === last.lon) {
      return ring.slice(0, -1);
    }
  }
  return ring;
}

export function closeRing(ring: LatLon[]): LatLon[] {
  if (ring.length === 0) return ring;
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first.lat === last.lat && first.lon === last.lon) return ring;
  return [...ring, { lat: first.lat, lon: first.lon }];
}

function isPointOnSegment(point: LatLon, a: LatLon, b: LatLon): boolean {
  // Treat longitude as x and latitude as y for the planar calculation.
  const cross = (b.lon - a.lon) * (point.lat - a.lat) - (b.lat - a.lat) * (point.lon - a.lon);
  if (Math.abs(cross) > EPSILON) return false;
  if (
    point.lon < Math.min(a.lon, b.lon) - EPSILON ||
    point.lon > Math.max(a.lon, b.lon) + EPSILON ||
    point.lat < Math.min(a.lat, b.lat) - EPSILON ||
    point.lat > Math.max(a.lat, b.lat) + EPSILON
  ) {
    return false;
  }
  return true;
}

/**
 * Boundary-inclusive point-in-ring test. Uses a ray cast and separately checks
 * every edge so vertices and edges are classified as "boundary".
 */
export function classifyPointInRing(
  point: LatLon,
  ring: LatLon[],
): 'inside' | 'boundary' | 'outside' {
  const vertices = uniqueRing(ring);
  if (vertices.length < 3) return 'outside';

  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    if (isPointOnSegment(point, a, b)) return 'boundary';
  }

  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i, i += 1) {
    const a = vertices[i]!;
    const b = vertices[j]!;
    const intersects =
      a.lat > point.lat !== b.lat > point.lat &&
      point.lon < ((b.lon - a.lon) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lon;
    if (intersects) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

/**
 * A point strictly inside a hole is excluded. A point on the hole's boundary
 * is on a zone boundary and therefore counts as inside (per the brief).
 */
export function classifyPointInPolygon(
  point: LatLon,
  polygon: ZonePolygon,
): 'inside' | 'hole' | 'outside' {
  const outer = classifyPointInRing(point, polygon.outer);
  if (outer === 'outside') return 'outside';

  for (const hole of polygon.holes) {
    if (classifyPointInRing(point, hole) === 'inside') return 'hole';
  }
  return 'inside';
}

export function classifyPointInZone(
  zone: ServiceZone,
  point: LatLon,
): 'inside' | 'hole' | 'outside' {
  let inHole = false;
  for (const polygon of zone.polygons) {
    const relation = classifyPointInPolygon(point, polygon);
    if (relation === 'inside') return 'inside';
    if (relation === 'hole') inHole = true;
  }
  return inHole ? 'hole' : 'outside';
}

function signedRingArea(ring: LatLon[]): number {
  const vertices = uniqueRing(ring);
  let sum = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    sum += a.lon * b.lat - b.lon * a.lat;
  }
  return sum / 2;
}

/** Planar square-degree area, holes subtracted. A relative, not geodetic, measure. */
export function zoneArea(zonesPolygons: ZonePolygon[]): number {
  let area = 0;
  for (const polygon of zonesPolygons) {
    area += Math.abs(signedRingArea(polygon.outer));
    for (const hole of polygon.holes) {
      area -= Math.abs(signedRingArea(hole));
    }
  }
  return Math.max(area, 0);
}

export function haversineDistanceKm(a: LatLon, b: LatLon): number {
  const toRad = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
