import { repairersCsv, serviceZonesGeoJson } from '../../generated/reference-data';
import { loadDatasetFromTexts } from '../domain/dataset';
import type { Dataset } from '../domain/types';

/**
 * The data pack is tiny and fixed for a given deployment. Bundling the two raw
 * strings with the server code removes any dependence on the SSR runtime's
 * working directory or file-tracing behaviour (Amplify Hosting, local tests and
 * any other host all load exactly the same bytes).
 */
export function loadBundledDataset(now: Date = new Date()): Dataset {
  return loadDatasetFromTexts(serviceZonesGeoJson, repairersCsv, now);
}
