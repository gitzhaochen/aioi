import type {
  DataIssue,
  LatLon,
  ServiceZone,
  ZonePolygon,
  ZoneSelection,
  ZoneTieBreak,
} from './types';
import { nzDateString } from './dates';
import { isDateWithinRange } from './dates';
import { isInNewZealand, classifyPointInZone, zoneArea } from './geo';
import { isRecord } from './guards';
import { isFiniteNumber } from './guards';
import { isValidIsoDate } from './dates';
import { normalizeIdentifier, sanitizeDisplayText } from './cleaning';
import { DataFormatError } from './errors';

interface RawPair {
  lon: number;
  lat: number;
}

function normalizeGeometry(
  geometry: unknown,
  zoneId: string,
  sourceIndex: number,
  issues: DataIssue[],
): ZonePolygon[] | null {
  if (!isRecord(geometry)) {
    issues.push({
      code: 'INVALID_ZONE_GEOMETRY',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry',
      message: `Zone ${zoneId} has no geometry object.`,
      action: 'Zone quarantined; it cannot be matched until the geometry is fixed.',
    });
    return null;
  }

  const type = geometry.type;
  const coordinates = geometry.coordinates;
  let polygonsRaw: unknown;
  if (type === 'Polygon') {
    polygonsRaw = [coordinates];
  } else if (type === 'MultiPolygon') {
    polygonsRaw = coordinates;
  } else {
    issues.push({
      code: 'UNSUPPORTED_ZONE_GEOMETRY',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry.type',
      message: `Zone ${zoneId} uses unsupported geometry type ${String(type)}.`,
      action: 'Zone quarantined; only Polygon and MultiPolygon are supported.',
    });
    return null;
  }

  if (!Array.isArray(polygonsRaw)) {
    issues.push({
      code: 'INVALID_ZONE_GEOMETRY',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry.coordinates',
      message: `Zone ${zoneId} has malformed coordinates.`,
      action: 'Zone quarantined; it cannot be matched until the geometry is fixed.',
    });
    return null;
  }

  const rawPolygons: RawPair[][][] = [];
  let malformed = false;
  for (const polygonRaw of polygonsRaw) {
    if (!Array.isArray(polygonRaw)) {
      malformed = true;
      break;
    }
    const rings: RawPair[][] = [];
    for (const ringRaw of polygonRaw) {
      if (!Array.isArray(ringRaw)) {
        malformed = true;
        break;
      }
      const ring: RawPair[] = [];
      for (const position of ringRaw) {
        if (
          !Array.isArray(position) ||
          position.length < 2 ||
          !isFiniteNumber(position[0]) ||
          !isFiniteNumber(position[1])
        ) {
          malformed = true;
          break;
        }
        ring.push({ lon: position[0], lat: position[1] });
      }
      if (malformed) break;
      rings.push(ring);
    }
    if (malformed) break;
    if (rings.length === 0) {
      malformed = true;
      break;
    }
    rawPolygons.push(rings);
  }

  if (malformed || rawPolygons.length === 0) {
    issues.push({
      code: 'INVALID_ZONE_GEOMETRY',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry.coordinates',
      message: `Zone ${zoneId} has a malformed coordinate ring.`,
      action: 'Zone quarantined; it cannot be matched until the geometry is fixed.',
    });
    return null;
  }

  // GeoJSON is [longitude, latitude]. The supplied STH layer is [latitude,
  // longitude]. Detect the mistake only when the whole geometry fits NZ after
  // swapping; otherwise quarantine rather than guess.
  const allPairs = rawPolygons.flatMap((rings) => rings.flat());
  const directFit = allPairs.filter((pair) => isInNewZealand(pair.lat, pair.lon)).length;
  const swappedFit = allPairs.filter((pair) => isInNewZealand(pair.lon, pair.lat)).length;
  let swapped = false;
  if (directFit === allPairs.length) {
    swapped = false;
  } else if (swappedFit === allPairs.length) {
    swapped = true;
    issues.push({
      code: 'ZONE_COORDINATES_SWAPPED',
      severity: 'WARNING',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry.coordinates',
      message: `Zone ${zoneId} coordinates were supplied as [latitude, longitude] instead of GeoJSON's [longitude, latitude].`,
      action:
        'All positions were swapped before matching; fix the source geometry when convenient.',
    });
  } else {
    issues.push({
      code: 'ZONE_COORDINATES_OUTSIDE_NZ',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field: 'geometry.coordinates',
      message: `Zone ${zoneId} has coordinates that do not fit New Zealand in either axis order.`,
      action: 'Zone quarantined; review the source geometry.',
    });
    return null;
  }

  const normalizedPolygons: ZonePolygon[] = [];
  for (const rings of rawPolygons) {
    const normalizedRings: LatLon[][] = [];
    for (const ring of rings) {
      const points: LatLon[] = ring.map((pair) =>
        swapped ? { lat: pair.lon, lon: pair.lat } : { lat: pair.lat, lon: pair.lon },
      );
      if (points.length < 3) {
        issues.push({
          code: 'DEGENERATE_ZONE_RING',
          severity: 'ERROR',
          source: 'zones',
          recordId: zoneId,
          field: 'geometry.coordinates',
          message: `Zone ${zoneId} has a ring with fewer than three positions.`,
          action: 'Zone quarantined; it cannot be matched until the ring is fixed.',
        });
        return null;
      }

      const first = points[0]!;
      const last = points[points.length - 1]!;
      if (first.lat !== last.lat || first.lon !== last.lon) {
        points.push({ lat: first.lat, lon: first.lon });
        issues.push({
          code: 'ZONE_RING_NOT_CLOSED',
          severity: 'WARNING',
          source: 'zones',
          recordId: zoneId,
          field: 'geometry.coordinates',
          message: `Zone ${zoneId} has a ring that is not closed (first and last positions differ).`,
          action: 'The ring was closed automatically before matching.',
        });
      }
      normalizedRings.push(points);
    }
    normalizedPolygons.push({
      outer: normalizedRings[0]!,
      holes: normalizedRings.slice(1),
    });
  }

  return normalizedPolygons;
}

function parseDateBound(
  value: unknown,
  zoneId: string,
  field: 'valid_from' | 'valid_to',
  issues: DataIssue[],
): { value: string | null; valid: boolean } {
  if (value === null || value === undefined || value === '') {
    return { value: null, valid: true };
  }
  if (typeof value !== 'string' || !isValidIsoDate(value)) {
    issues.push({
      code: 'INVALID_ZONE_DATE',
      severity: 'ERROR',
      source: 'zones',
      recordId: zoneId,
      field,
      message: `Zone ${zoneId} has invalid ${field} value ${JSON.stringify(value)}.`,
      action: 'Zone version retained for reporting but excluded from matching.',
    });
    return { value: null, valid: false };
  }
  return { value, valid: true };
}

export interface ParsedZones {
  zones: ServiceZone[];
  issues: DataIssue[];
}

export function parseZones(input: unknown): ParsedZones {
  const issues: DataIssue[] = [];
  if (!isRecord(input) || input.type !== 'FeatureCollection' || !Array.isArray(input.features)) {
    throw new DataFormatError('service_zones.geojson must be a GeoJSON FeatureCollection.');
  }

  const zones: ServiceZone[] = [];
  input.features.forEach((feature, sourceIndex) => {
    if (!isRecord(feature) || !isRecord(feature.properties)) {
      issues.push({
        code: 'INVALID_ZONE_FEATURE',
        severity: 'ERROR',
        source: 'zones',
        message: `Feature at index ${sourceIndex} is missing properties.`,
        action: 'Feature skipped.',
      });
      return;
    }

    const properties = feature.properties;
    if (typeof properties.zone_id !== 'string' || properties.zone_id.trim().length === 0) {
      issues.push({
        code: 'MISSING_ZONE_ID',
        severity: 'ERROR',
        source: 'zones',
        message: `Feature at index ${sourceIndex} has no zone_id.`,
        action: 'Feature skipped.',
      });
      return;
    }

    const zoneId = normalizeIdentifier(properties.zone_id);
    if (zoneId !== properties.zone_id.trim()) {
      issues.push({
        code: 'ZONE_ID_NORMALIZED',
        severity: 'INFO',
        source: 'zones',
        recordId: zoneId,
        field: 'zone_id',
        message: `Zone id ${JSON.stringify(properties.zone_id)} was normalised to ${zoneId}.`,
        action: 'Matching uses the normalised uppercase id.',
      });
    }

    const rawName = typeof properties.name === 'string' ? properties.name : '';
    const sanitized = sanitizeDisplayText(rawName);
    if (rawName.length > 0 && sanitized.changed) {
      issues.push({
        code: 'UNSAFE_ZONE_NAME',
        severity: 'WARNING',
        source: 'zones',
        recordId: zoneId,
        field: 'name',
        message: `Zone ${zoneId} name contained markup or control characters.`,
        action: 'Markup/control characters removed; zone names are output as plain text.',
      });
    }

    const name = sanitized.value.length > 0 ? sanitized.value : zoneId;
    if (sanitized.value.length === 0) {
      issues.push({
        code: 'MISSING_ZONE_NAME',
        severity: 'WARNING',
        source: 'zones',
        recordId: zoneId,
        field: 'name',
        message: `Zone ${zoneId} has no usable name.`,
        action: `Falls back to the zone id (${zoneId}).`,
      });
    }

    if (!isFiniteNumber(properties.priority) || !Number.isInteger(properties.priority)) {
      issues.push({
        code: 'INVALID_ZONE_PRIORITY',
        severity: 'ERROR',
        source: 'zones',
        recordId: zoneId,
        field: 'priority',
        message: `Zone ${zoneId} has an invalid priority.`,
        action: 'Zone quarantined; priority is required to order overlapping zones.',
      });
      return;
    }

    let active = false;
    if (typeof properties.active === 'boolean') {
      active = properties.active;
    } else {
      issues.push({
        code: 'INVALID_ZONE_ACTIVE',
        severity: 'WARNING',
        source: 'zones',
        recordId: zoneId,
        field: 'active',
        message: `Zone ${zoneId} has a non-boolean active flag.`,
        action: 'Treated as inactive; fix the source flag to enable it.',
      });
    }
    if (!active) {
      issues.push({
        code: 'ZONE_INACTIVE',
        severity: 'INFO',
        source: 'zones',
        recordId: zoneId,
        field: 'active',
        message: `Zone ${zoneId} (${name}) is marked inactive.`,
        action: 'Excluded from matching while active is false.',
      });
    }

    const validFrom = parseDateBound(properties.valid_from, zoneId, 'valid_from', issues);
    const validTo = parseDateBound(properties.valid_to, zoneId, 'valid_to', issues);
    if (validFrom.valid && validTo.valid && validFrom.value && validTo.value) {
      if (validFrom.value > validTo.value) {
        issues.push({
          code: 'INVALID_ZONE_VALIDITY_RANGE',
          severity: 'ERROR',
          source: 'zones',
          recordId: zoneId,
          field: 'valid_from',
          message: `Zone ${zoneId} has valid_from after valid_to.`,
          action: 'Zone version excluded from matching.',
        });
      }
    }

    const polygons = normalizeGeometry(feature.geometry, zoneId, sourceIndex, issues);
    if (polygons === null) return;

    const dateRangeValid =
      validFrom.valid &&
      validTo.valid &&
      !(validFrom.value && validTo.value && validFrom.value > validTo.value);

    zones.push({
      id: zoneId,
      name,
      priority: properties.priority,
      active,
      validFrom: validFrom.value,
      validTo: validTo.value,
      dateRangeValid,
      polygons,
      area: zoneArea(polygons),
      sourceIndex,
      notes:
        typeof properties.notes === 'string'
          ? sanitizeDisplayText(properties.notes, 500).value
          : undefined,
    });
  });

  // Multiple dated versions of one zone_id are expected. Flag overlapping
  // validity periods because more than one version could be eligible at once.
  const byId = new Map<string, ServiceZone[]>();
  for (const zone of zones) {
    const group = byId.get(zone.id) ?? [];
    group.push(zone);
    byId.set(zone.id, group);
  }
  for (const [id, versions] of byId) {
    if (versions.length < 2) continue;
    for (let i = 0; i < versions.length; i += 1) {
      for (let j = i + 1; j < versions.length; j += 1) {
        const a = versions[i]!;
        const b = versions[j]!;
        if (!a.dateRangeValid || !b.dateRangeValid) continue;
        if (!a.active || !b.active) continue;
        const aStartsAfterBEnds =
          b.validTo !== null && a.validFrom !== null && a.validFrom > b.validTo;
        const bStartsAfterAEnds =
          a.validTo !== null && b.validFrom !== null && b.validFrom > a.validTo;
        if (!aStartsAfterBEnds && !bStartsAfterAEnds) {
          issues.push({
            code: 'ZONE_VALIDITY_OVERLAP',
            severity: 'WARNING',
            source: 'zones',
            recordId: id,
            field: 'valid_from/valid_to',
            message: `Zone ${id} has overlapping active versions that could be eligible at the same time.`,
            action:
              'Matching chooses the eligible version with the latest valid_from (then later input order). Correct the dates to remove ambiguity.',
          });
        }
      }
    }
  }

  return { zones, issues };
}

export function isZoneEligible(zone: ServiceZone, nzDate: string): boolean {
  return (
    zone.active && zone.dateRangeValid && isDateWithinRange(nzDate, zone.validFrom, zone.validTo)
  );
}

function compareVersions(a: ServiceZone, b: ServiceZone): number {
  // Latest valid_from wins; null (open-ended start) is the earliest.
  if (a.validFrom !== b.validFrom) {
    if (a.validFrom === null) return -1;
    if (b.validFrom === null) return 1;
    return a.validFrom < b.validFrom ? -1 : 1;
  }
  return a.sourceIndex - b.sourceIndex;
}

function collapseVersions(members: ServiceZone[]): ServiceZone[] {
  const latest = new Map<string, ServiceZone>();
  for (const zone of members) {
    const current = latest.get(zone.id);
    if (!current || compareVersions(zone, current) > 0) {
      latest.set(zone.id, zone);
    }
  }
  return [...latest.values()];
}

export function compareZonesForTieBreak(
  a: ServiceZone,
  b: ServiceZone,
  tieBreak: ZoneTieBreak,
): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (tieBreak === 'area' && a.area !== b.area) return a.area - b.area;
  if (tieBreak === 'zone-id' && a.id !== b.id) return a.id < b.id ? -1 : 1;
  if (tieBreak === 'document-order' && a.sourceIndex !== b.sourceIndex) {
    return a.sourceIndex - b.sourceIndex;
  }
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.sourceIndex - b.sourceIndex;
}

export function selectZone(
  zones: ServiceZone[],
  point: LatLon,
  nzDate: string = nzDateString(),
  tieBreak: ZoneTieBreak = 'area',
): ZoneSelection {
  const eligible = zones.filter((zone) => isZoneEligible(zone, nzDate));
  const members: ServiceZone[] = [];
  const holeZones: ServiceZone[] = [];

  for (const zone of eligible) {
    const relation = classifyPointInZone(zone, point);
    if (relation === 'inside') {
      members.push(zone);
    } else if (relation === 'hole') {
      holeZones.push(zone);
    }
  }

  if (members.length > 0) {
    const candidates = collapseVersions(members);
    candidates.sort((a, b) => compareZonesForTieBreak(a, b, tieBreak));
    return { status: 'MATCHED', zone: candidates[0]!, holeZoneIds: [] };
  }

  if (holeZones.length > 0) {
    return {
      status: 'MANUAL_REFERRAL',
      zone: null,
      holeZoneIds: [...new Set(holeZones.map((zone) => zone.id))].sort(),
    };
  }

  return { status: 'OUTSIDE', zone: null, holeZoneIds: [] };
}
