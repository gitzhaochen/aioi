import { parse as parseCsv } from 'csv-parse/sync';
import type {
  DataIssue,
  LatLon,
  RankedRepairer,
  Repairer,
  RepairerStatus,
  ServiceZone,
} from './types';
import { DataFormatError } from './errors';
import { haversineDistanceKm, isInNewZealand } from './geo';
import {
  normalizeIdentifier,
  normalizeRepairerStatus,
  normalizeZoneIdList,
  parseFiniteNumber,
  parseNonNegativeInteger,
  sanitizeDisplayText,
} from './cleaning';

const REQUIRED_COLUMNS = [
  'repairer_id',
  'name',
  'zone_ids',
  'latitude',
  'longitude',
  'status',
  'weekly_capacity',
] as const;

interface ParsedLocation {
  location: LatLon | null;
  issue?: {
    code: string;
    severity: 'WARNING' | 'ERROR';
    field?: string;
    message: string;
    action: string;
  };
}

function normalizeRepairerLocation(latitudeText: string, longitudeText: string): ParsedLocation {
  const rawLat = parseFiniteNumber(latitudeText);
  const rawLon = parseFiniteNumber(longitudeText);
  if (rawLat === null || rawLon === null) {
    const bothEmpty = latitudeText.trim() === '' && longitudeText.trim() === '';
    return {
      location: null,
      issue: bothEmpty
        ? {
            code: 'MISSING_REPAIRER_COORDINATES',
            severity: 'WARNING',
            field: 'latitude/longitude',
            message: 'Repairer has no latitude/longitude.',
            action:
              'Repairer retained for reporting but cannot be ranked or recommended until coordinates are supplied.',
          }
        : {
            code: 'INVALID_REPAIRER_COORDINATES',
            severity: 'WARNING',
            field: 'latitude/longitude',
            message: 'Repairer has a non-numeric latitude or longitude.',
            action: 'Repairer excluded from recommendations until coordinates are fixed.',
          },
    };
  }

  if (isInNewZealand(rawLat, rawLon)) {
    return { location: { lat: rawLat, lon: rawLon } };
  }

  if (isInNewZealand(rawLon, rawLat)) {
    return {
      location: { lat: rawLon, lon: rawLat },
      issue: {
        code: 'REPAIRER_COORDINATES_SWAPPED',
        severity: 'WARNING',
        field: 'latitude/longitude',
        message: 'Repairer latitude and longitude appear to be swapped.',
        action: 'Coordinates were swapped before matching; fix the source row when convenient.',
      },
    };
  }

  if (isInNewZealand(-rawLat, rawLon)) {
    return {
      location: { lat: -rawLat, lon: rawLon },
      issue: {
        code: 'REPAIRER_LATITUDE_SIGN_CORRECTED',
        severity: 'WARNING',
        field: 'latitude',
        message: 'Repairer latitude was positive but its longitude is in New Zealand.',
        action: 'The latitude sign was corrected; fix the source row when convenient.',
      },
    };
  }

  return {
    location: null,
    issue: {
      code: 'REPAIRER_COORDINATES_OUTSIDE_NZ',
      severity: 'WARNING',
      field: 'latitude/longitude',
      message: 'Repairer coordinates are outside the New Zealand bounding box.',
      action: 'Repairer excluded from recommendations until coordinates are fixed.',
    },
  };
}

export interface ParsedRepairers {
  repairers: Repairer[];
  issues: DataIssue[];
}

export function parseRepairers(csvText: string): ParsedRepairers {
  const issues: DataIssue[] = [];
  let records: string[][];
  try {
    records = parseCsv(csvText, {
      bom: true,
      columns: false,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: false,
    }) as string[][];
  } catch (error) {
    throw new DataFormatError(
      `repairers.csv could not be parsed as CSV: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }

  const header = records[0];
  if (!header) throw new DataFormatError('repairers.csv is empty.');

  const normalizedHeader = header.map((name) => name.trim().toLowerCase());
  const columns = new Map<string, number>();
  normalizedHeader.forEach((name, index) => {
    if (!columns.has(name)) columns.set(name, index);
  });
  const missing = REQUIRED_COLUMNS.filter((name) => !columns.has(name));
  if (missing.length > 0) {
    throw new DataFormatError(`repairers.csv is missing required columns: ${missing.join(', ')}.`);
  }

  const repairers: Repairer[] = [];
  const seenIds = new Map<string, Repairer>();

  records.slice(1).forEach((row, rowIndex) => {
    const line = rowIndex + 2;
    if (row.length !== header.length) {
      issues.push({
        code: 'REPAIRER_ROW_COLUMN_COUNT',
        severity: 'WARNING',
        source: 'repairers',
        message: `repairers.csv line ${line} has ${row.length} columns; expected ${header.length}.`,
        action: 'Known columns were read; missing values were handled as empty.',
      });
    }

    const cell = (name: string): string => {
      const index = columns.get(name);
      return index === undefined ? '' : (row[index] ?? '');
    };

    const rawId = cell('repairer_id');
    const id = normalizeIdentifier(rawId);
    if (id.length === 0) {
      issues.push({
        code: 'MISSING_REPAIRER_ID',
        severity: 'ERROR',
        source: 'repairers',
        message: `repairers.csv line ${line} has no repairer_id.`,
        action: 'Row skipped.',
      });
      return;
    }

    const existing = seenIds.get(id);
    if (existing) {
      issues.push({
        code: 'DUPLICATE_REPAIRER_ID',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        message: `Repairer ${id} appears again on line ${line}; the first occurrence is used.`,
        action:
          'Duplicate row ignored. Confirm the correct row (name, coordinates, capacity) with the claims team.',
      });
      return;
    }

    const rawName = cell('name');
    const sanitized = sanitizeDisplayText(rawName);
    if (sanitized.changed && rawName.length > 0) {
      issues.push({
        code: 'UNSAFE_REPAIRER_NAME',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        field: 'name',
        message: `Repairer ${id} name contained markup or control characters.`,
        action:
          'Markup/control characters removed. The API/UI return plain text and React escapes it; no HTML is rendered.',
      });
    }
    const name = sanitized.value.length > 0 ? sanitized.value : id;
    if (sanitized.value.length === 0) {
      issues.push({
        code: 'MISSING_REPAIRER_NAME',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        field: 'name',
        message: `Repairer ${id} has no usable name.`,
        action: `Falls back to the repairer id (${id}).`,
      });
    }

    const sanitizedPhone = sanitizeDisplayText(cell('phone'), 40).value;
    const phone = sanitizedPhone.length > 0 ? sanitizedPhone : null;

    const rawZones = cell('zone_ids');
    const zoneIds = normalizeZoneIdList(rawZones);
    if (zoneIds.length === 0) {
      issues.push({
        code: 'MISSING_REPAIRER_ZONES',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        field: 'zone_ids',
        message: `Repairer ${id} does not list any zone_ids.`,
        action: 'Repairer retained but can never match a winning zone.',
      });
    } else if (zoneIds.join('|') !== rawZones.trim()) {
      issues.push({
        code: 'REPAIRER_ZONE_IDS_NORMALIZED',
        severity: 'INFO',
        source: 'repairers',
        recordId: id,
        field: 'zone_ids',
        message: `Repairer ${id} zone_ids were normalised.`,
        action: 'Zone ids are trimmed, uppercased, empty entries removed and duplicates removed.',
      });
    }

    const parsedLocation = normalizeRepairerLocation(cell('latitude'), cell('longitude'));
    if (parsedLocation.issue) {
      issues.push({
        code: parsedLocation.issue.code,
        severity: parsedLocation.issue.severity,
        source: 'repairers',
        recordId: id,
        field: parsedLocation.issue.field,
        message: parsedLocation.issue.message,
        action: parsedLocation.issue.action,
      });
    }

    const rawStatus = cell('status');
    const status: RepairerStatus = normalizeRepairerStatus(rawStatus);
    if (status === 'UNKNOWN') {
      issues.push({
        code: 'INVALID_REPAIRER_STATUS',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        field: 'status',
        message: `Repairer ${id} has an unrecognised status value.`,
        action: 'Treated as not ACTIVE; repairer is never recommended.',
      });
    } else if (rawStatus.trim() !== rawStatus || rawStatus !== status) {
      issues.push({
        code: 'REPAIRER_STATUS_NORMALIZED',
        severity: 'INFO',
        source: 'repairers',
        recordId: id,
        field: 'status',
        message: `Repairer ${id} status ${JSON.stringify(rawStatus)} was normalised to ${status}.`,
        action: 'Statuses are trimmed and compared case-insensitively.',
      });
    }

    const rawCapacity = cell('weekly_capacity');
    const parsedCapacity = parseNonNegativeInteger(rawCapacity);
    if (parsedCapacity === null) {
      issues.push({
        code: 'INVALID_WEEKLY_CAPACITY',
        severity: 'WARNING',
        source: 'repairers',
        recordId: id,
        field: 'weekly_capacity',
        message: `Repairer ${id} has an invalid weekly_capacity value.`,
        action: 'Treated as 0 for the distance-tie breaker.',
      });
    }

    const repairer: Repairer = {
      id,
      name,
      phone,
      zoneIds,
      location: parsedLocation.location,
      status,
      weeklyCapacity: parsedCapacity ?? 0,
      sourceIndex: rowIndex + 2,
    };
    seenIds.set(id, repairer);
    repairers.push(repairer);
  });

  return { repairers, issues };
}

/**
 * Referential checks need both files, so the loader calls this after parsing.
 */
export function checkRepairerZoneReferences(
  repairers: Repairer[],
  zones: ServiceZone[],
): DataIssue[] {
  const issues: DataIssue[] = [];
  const byId = new Map<string, ServiceZone[]>();
  for (const zone of zones) {
    const group = byId.get(zone.id) ?? [];
    group.push(zone);
    byId.set(zone.id, group);
  }

  for (const repairer of repairers) {
    for (const zoneId of repairer.zoneIds) {
      const versions = byId.get(zoneId);
      if (!versions || versions.length === 0) {
        issues.push({
          code: 'UNKNOWN_ZONE_REFERENCE',
          severity: 'WARNING',
          source: 'repairers',
          recordId: repairer.id,
          field: 'zone_ids',
          message: `Repairer ${repairer.id} references unknown zone ${zoneId}.`,
          action:
            'That zone reference is ignored; repairer is only recommended for known active zones.',
        });
        continue;
      }
      if (!versions.some((zone) => zone.active && zone.dateRangeValid)) {
        issues.push({
          code: 'INACTIVE_ZONE_REFERENCE',
          severity: 'INFO',
          source: 'repairers',
          recordId: repairer.id,
          field: 'zone_ids',
          message: `Repairer ${repairer.id} only services inactive zone ${zoneId}.`,
          action: 'Repairer will not be recommended until that zone is active and eligible.',
        });
      }
    }
  }
  return issues;
}

const DISTANCE_TIE_EPSILON_KM = 1e-9;

export function rankRepairers(
  repairers: Repairer[],
  zoneId: string,
  incident: LatLon,
  limit = 3,
): RankedRepairer[] {
  const candidates: RankedRepairer[] = [];
  for (const repairer of repairers) {
    if (repairer.status !== 'ACTIVE') continue;
    if (!repairer.location) continue;
    if (!repairer.zoneIds.includes(zoneId)) continue;
    candidates.push({
      repairer,
      distanceKm: haversineDistanceKm(incident, repairer.location),
    });
  }

  candidates.sort((a, b) => {
    if (Math.abs(a.distanceKm - b.distanceKm) > DISTANCE_TIE_EPSILON_KM) {
      return a.distanceKm - b.distanceKm;
    }
    if (a.repairer.weeklyCapacity !== b.repairer.weeklyCapacity) {
      return b.repairer.weeklyCapacity - a.repairer.weeklyCapacity;
    }
    return a.repairer.id < b.repairer.id ? -1 : a.repairer.id > b.repairer.id ? 1 : 0;
  });

  return candidates.slice(0, Math.max(0, limit));
}
