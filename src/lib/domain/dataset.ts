import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Dataset, DataIssue } from './types';
import { DataFormatError } from './errors';
import { parseZones } from './zones';
import { checkRepairerZoneReferences, parseRepairers } from './repairers';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function countIssuesBySeverity(issues: DataIssue[]): Record<DataIssue['severity'], number> {
  return issues.reduce(
    (counts, issue) => {
      counts[issue.severity] += 1;
      return counts;
    },
    { INFO: 0, WARNING: 0, ERROR: 0 },
  );
}

/**
 * Parse and clean the supplied file contents. The web runtime uses the
 * build-time bundled strings while tests and the data-quality report use the
 * same function with contents read from disk.
 */
export function loadDatasetFromTexts(
  zonesText: string,
  repairersText: string,
  now: Date = new Date(),
): Dataset {
  let zonesJson: unknown;
  try {
    zonesJson = JSON.parse(zonesText);
  } catch {
    throw new DataFormatError('service_zones.geojson is not valid JSON.');
  }

  const parsedZones = parseZones(zonesJson);
  const parsedRepairers = parseRepairers(repairersText);
  const issues: DataIssue[] = [
    ...parsedZones.issues,
    ...parsedRepairers.issues,
    ...checkRepairerZoneReferences(parsedRepairers.repairers, parsedZones.zones),
  ];

  return {
    zones: parsedZones.zones,
    repairers: parsedRepairers.repairers,
    issues,
    loadedAt: now.toISOString(),
    checksums: {
      zones: sha256(zonesText),
      repairers: sha256(repairersText),
    },
  };
}

/**
 * Load and clean the supplied files from disk. Individual bad rows/features
 * become issues; only unreadable or structurally unusable files throw.
 */
export function loadDatasetFromDirectory(dataDir: string, now: Date = new Date()): Dataset {
  let zonesText: string;
  let repairersText: string;
  try {
    zonesText = readFileSync(path.join(dataDir, 'service_zones.geojson'), 'utf8');
  } catch {
    throw new DataFormatError('Could not read service_zones.geojson.');
  }
  try {
    repairersText = readFileSync(path.join(dataDir, 'repairers.csv'), 'utf8');
  } catch {
    throw new DataFormatError('Could not read repairers.csv.');
  }
  return loadDatasetFromTexts(zonesText, repairersText, now);
}
