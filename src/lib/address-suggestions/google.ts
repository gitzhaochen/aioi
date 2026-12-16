import {
  AddressSuggestionUnavailableError,
  type AddressSuggestionFailureDetails,
} from '../domain/errors';
import type { AddressSuggestion, AddressSuggestionProvider } from './types';

export const DEFAULT_GOOGLE_PLACES_AUTOCOMPLETE_URL =
  'https://places.googleapis.com/v1/places:autocomplete';

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_SUGGESTIONS = 5;

interface GoogleText {
  text?: string;
}

interface GooglePlacePrediction {
  placeId?: string;
  text?: GoogleText;
  structuredFormat?: {
    mainText?: GoogleText;
    secondaryText?: GoogleText;
  };
}

interface GoogleAutocompleteResponse {
  suggestions?: Array<{
    placePrediction?: GooglePlacePrediction;
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

export interface GooglePlacesSuggestionOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

function trimmed(value: string | undefined): string {
  return value?.trim() ?? '';
}

/**
 * Google Places API (New) Autocomplete client. It is called from our server so
 * the Places key never enters the browser bundle and no Google JavaScript is
 * loaded under the nonce CSP. Results are not cached or written to logs.
 */
export class GooglePlacesAddressSuggestions implements AddressSuggestionProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly endpoint: string;

  constructor(options: GooglePlacesSuggestionOptions) {
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.endpoint = options.endpoint ?? DEFAULT_GOOGLE_PLACES_AUTOCOMPLETE_URL;
  }

  async suggest(query: string): Promise<AddressSuggestion[]> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
        },
        body: JSON.stringify({
          input: query,
          languageCode: 'en',
          includedRegionCodes: ['nz'],
          includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route'],
          includeQueryPredictions: false,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new AddressSuggestionUnavailableError(undefined, {
        upstreamCode: 'NETWORK_ERROR',
      });
    }

    if (!response.ok) {
      const details: AddressSuggestionFailureDetails = {
        upstreamStatus: response.status,
        upstreamCode: `HTTP_${response.status}`,
      };
      try {
        const errorBody = (await response.json()) as GoogleAutocompleteResponse;
        if (errorBody.error?.status) details.upstreamCode = errorBody.error.status;
      } catch {
        // The HTTP status is enough for the operator-facing diagnostic.
      }
      throw new AddressSuggestionUnavailableError(undefined, details);
    }

    let body: GoogleAutocompleteResponse;
    try {
      body = (await response.json()) as GoogleAutocompleteResponse;
    } catch {
      throw new AddressSuggestionUnavailableError(undefined, {
        upstreamStatus: response.status,
        upstreamCode: 'INVALID_RESPONSE',
      });
    }
    if (body.error) {
      throw new AddressSuggestionUnavailableError(undefined, {
        upstreamStatus: response.status,
        upstreamCode: body.error.status ?? 'API_ERROR',
      });
    }

    const unique = new Map<string, AddressSuggestion>();
    for (const suggestion of body.suggestions ?? []) {
      const prediction = suggestion.placePrediction;
      if (!prediction) continue;

      const label = trimmed(prediction.text?.text);
      const placeId = trimmed(prediction.placeId);
      if (!label || !placeId) continue;

      const primaryText =
        trimmed(prediction.structuredFormat?.mainText?.text) ||
        label.split(',')[0]?.trim() ||
        label;
      const secondaryText =
        trimmed(prediction.structuredFormat?.secondaryText?.text) ||
        label.split(',').slice(1).join(', ').trim();

      if (!unique.has(placeId)) {
        unique.set(placeId, { placeId, label, primaryText, secondaryText });
      }
      if (unique.size >= MAX_SUGGESTIONS) break;
    }
    return [...unique.values()];
  }
}
