'use client';

import { useEffect, useRef, useState } from 'react';
import type { AddressSuggestion, LocateResponse } from '@/lib/api-types';
import { isInNewZealand } from '@/lib/domain/geo';

interface LocatorProps {
  googleMapsEmbedApiKey: string | null;
  placeAutocompleteEnabled: boolean;
}

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading'; source: 'address' | 'location' }
  | { kind: 'result'; data: LocateResponse }
  | { kind: 'error'; message: string; retryable: boolean };

const MAX_ADDRESS_LENGTH = 200;
const MIN_SUGGESTION_QUERY_LENGTH = 3;
const SUGGESTION_DEBOUNCE_MS = 300;
const SUGGESTION_BLUR_CLOSE_MS = 150;
const SUGGESTION_LIST_ID = 'address-suggestions';

type SuggestionStatus = 'idle' | 'loading' | 'ready' | 'error';
type LocatePayload = { address: string } | { location: { lat: number; lon: number } };

function suggestionOptionId(index: number): string {
  return `address-suggestion-${index}`;
}

function parseSuggestions(payload: unknown): AddressSuggestion[] | null {
  if (typeof payload !== 'object' || payload === null || !('suggestions' in payload)) return null;
  const raw = (payload as { suggestions?: unknown }).suggestions;
  if (!Array.isArray(raw)) return null;

  const valid: AddressSuggestion[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.placeId !== 'string' || typeof candidate.label !== 'string') continue;
    if (candidate.label.trim().length === 0) continue;
    valid.push({
      placeId: candidate.placeId,
      label: candidate.label,
      primaryText:
        typeof candidate.primaryText === 'string' && candidate.primaryText.trim().length > 0
          ? candidate.primaryText
          : candidate.label,
      secondaryText: typeof candidate.secondaryText === 'string' ? candidate.secondaryText : '',
    });
    if (valid.length === 5) break;
  }
  return valid;
}

function validateClientAddress(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0) return 'Enter a street address.';
  if (value.length > MAX_ADDRESS_LENGTH) {
    return `Address must be ${MAX_ADDRESS_LENGTH} characters or fewer.`;
  }
  if (/[<>]/.test(value)) return 'Address must not contain angle brackets.';
  if (!/\p{L}/u.test(value)) return 'Enter a valid street address.';
  return null;
}

function requestCurrentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 10_000,
      maximumAge: 60_000,
    });
  });
}

function geolocationErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : null;
  if (code === 1) {
    return 'Location access was denied. Allow location access or enter the address manually.';
  }
  if (code === 2) {
    return 'Your current location could not be determined. Please enter the address manually.';
  }
  if (code === 3) {
    return 'Finding your location took too long. Please try again or enter the address manually.';
  }
  return 'Your current location is unavailable. Please enter the address manually.';
}

function formatDistance(distanceKm: number): string {
  return `${distanceKm.toFixed(2)} km`;
}

function MapEmbed({
  apiKey,
  lat,
  lon,
  label,
}: {
  apiKey: string;
  lat: number;
  lon: number;
  label: string;
}) {
  const src = `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(
    apiKey,
  )}&q=${lat},${lon}&zoom=14&language=en`;
  return (
    <div className="map-frame">
      <iframe
        src={src}
        title={`Google map showing ${label}`}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
      />
    </div>
  );
}

function SuggestionList({
  suggestions,
  activeIndex,
  onActive,
  onSelect,
}: {
  suggestions: AddressSuggestion[];
  activeIndex: number;
  onActive: (index: number) => void;
  onSelect: (suggestion: AddressSuggestion) => void;
}) {
  return (
    <div className="suggestion-panel">
      <div
        id={SUGGESTION_LIST_ID}
        role="listbox"
        aria-label="Address suggestions"
        className="suggestion-list"
      >
        {suggestions.map((suggestion, index) => (
          <button
            key={`${suggestion.placeId}-${index}`}
            id={suggestionOptionId(index)}
            type="button"
            role="option"
            aria-label={suggestion.label}
            aria-selected={index === activeIndex}
            tabIndex={-1}
            className="suggestion-option"
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onActive(index)}
            onClick={() => onSelect(suggestion)}
          >
            <span className="suggestion-primary">{suggestion.primaryText}</span>
            {suggestion.secondaryText ? (
              <span className="suggestion-secondary">{suggestion.secondaryText}</span>
            ) : null}
          </button>
        ))}
      </div>
      <p className="suggestion-attribution">
        Powered by{' '}
        <a href="https://maps.google.com/" target="_blank" rel="noreferrer">
          Google Maps
        </a>
      </p>
    </div>
  );
}

export default function Locator({ googleMapsEmbedApiKey, placeAutocompleteEnabled }: LocatorProps) {
  const [input, setInput] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [state, setState] = useState<ViewState>({ kind: 'idle' });
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [suggestionStatus, setSuggestionStatus] = useState<SuggestionStatus>('idle');
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sequenceRef = useRef(0);
  const lastLocationRequestRef = useRef<{ lat: number; lon: number } | null>(null);
  const suggestionAbortRef = useRef<AbortController | null>(null);
  const suggestionSequenceRef = useRef(0);
  const suggestionTimerRef = useRef<number | null>(null);
  const suggestionBlurTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  const loading = state.kind === 'loading';
  const busy = loading || locating;
  const showSuggestions = placeAutocompleteEnabled && suggestionsOpen && suggestions.length > 0;
  const suggestionStatusText = !placeAutocompleteEnabled
    ? null
    : suggestionStatus === 'loading'
      ? 'Searching addresses…'
      : suggestionStatus === 'error'
        ? 'Address suggestions are unavailable. You can still enter the full address and search.'
        : suggestionStatus === 'ready' &&
            suggestions.length === 0 &&
            input.trim().length >= MIN_SUGGESTION_QUERY_LENGTH
          ? 'No matching addresses. You can still enter the full address and search.'
          : null;

  useEffect(() => {
    if (state.kind === 'result' || state.kind === 'error') {
      resultHeadingRef.current?.focus();
    }
  }, [state]);

  useEffect(() => {
    if (!showSuggestions || activeSuggestion < 0) return;
    document
      .getElementById(suggestionOptionId(activeSuggestion))
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeSuggestion, showSuggestions]);

  useEffect(
    () => () => {
      sequenceRef.current += 1;
      suggestionSequenceRef.current += 1;
      abortRef.current?.abort();
      suggestionAbortRef.current?.abort();
      if (suggestionTimerRef.current !== null) {
        window.clearTimeout(suggestionTimerRef.current);
      }
      if (suggestionBlurTimerRef.current !== null) {
        window.clearTimeout(suggestionBlurTimerRef.current);
      }
    },
    [],
  );

  function clearSuggestionTimer(): void {
    if (suggestionTimerRef.current !== null) {
      window.clearTimeout(suggestionTimerRef.current);
      suggestionTimerRef.current = null;
    }
  }

  function clearSuggestionBlurTimer(): void {
    if (suggestionBlurTimerRef.current !== null) {
      window.clearTimeout(suggestionBlurTimerRef.current);
      suggestionBlurTimerRef.current = null;
    }
  }

  function invalidateSuggestionRequest(): void {
    suggestionSequenceRef.current += 1;
    suggestionAbortRef.current?.abort();
  }

  function closeSuggestionList(): void {
    clearSuggestionTimer();
    clearSuggestionBlurTimer();
    invalidateSuggestionRequest();
    setSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    setSuggestionStatus('idle');
  }

  function scheduleSuggestions(value: string): void {
    if (!placeAutocompleteEnabled) return;
    clearSuggestionBlurTimer();
    invalidateSuggestionRequest();
    setSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    setSuggestionStatus('idle');

    const query = value.trim();
    if (query.length < MIN_SUGGESTION_QUERY_LENGTH || !/\p{L}/u.test(query)) return;

    const sequence = suggestionSequenceRef.current;
    suggestionTimerRef.current = window.setTimeout(() => {
      suggestionTimerRef.current = null;
      void loadSuggestions(query, sequence);
    }, SUGGESTION_DEBOUNCE_MS);
  }

  async function loadSuggestions(query: string, sequence: number): Promise<void> {
    if (sequence !== suggestionSequenceRef.current) return;

    const controller = new AbortController();
    suggestionAbortRef.current = controller;
    setSuggestionStatus('loading');
    const timeout = window.setTimeout(() => controller.abort(), 4000);

    try {
      const response = await fetch('/v1/address-suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: controller.signal,
        cache: 'no-store',
      });
      if (sequence !== suggestionSequenceRef.current) return;

      if (!response.ok) {
        setSuggestions([]);
        setSuggestionsOpen(false);
        setActiveSuggestion(-1);
        setSuggestionStatus('error');
        return;
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (sequence !== suggestionSequenceRef.current) return;

      const parsed = parseSuggestions(payload);
      if (parsed === null) {
        setSuggestions([]);
        setSuggestionsOpen(false);
        setActiveSuggestion(-1);
        setSuggestionStatus('error');
        return;
      }
      if (document.activeElement !== inputRef.current) return;

      setSuggestions(parsed);
      setSuggestionsOpen(parsed.length > 0);
      setActiveSuggestion(-1);
      setSuggestionStatus('ready');
    } catch {
      if (sequence !== suggestionSequenceRef.current) return;
      setSuggestions([]);
      setSuggestionsOpen(false);
      setActiveSuggestion(-1);
      setSuggestionStatus('error');
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function handleAddressChange(value: string): void {
    setInput(value);
    if (fieldError) setFieldError(null);
    if (locationError) setLocationError(null);
    lastLocationRequestRef.current = null;
    scheduleSuggestions(value);
  }

  function selectSuggestion(suggestion: AddressSuggestion): void {
    closeSuggestionList();
    setInput(suggestion.label);
    setFieldError(null);
    setLocationError(null);
    lastLocationRequestRef.current = null;
    inputRef.current?.focus();
  }

  function handleAddressKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (!showSuggestions) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveSuggestion((current) => (current + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSuggestion((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
      return;
    }
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      closeSuggestionList();
      return;
    }
    if (event.key === 'Enter' && activeSuggestion >= 0) {
      const suggestion = suggestions[activeSuggestion];
      if (suggestion) {
        event.preventDefault();
        selectSuggestion(suggestion);
      }
    }
  }

  function handleAddressBlur(): void {
    clearSuggestionBlurTimer();
    suggestionBlurTimerRef.current = window.setTimeout(() => {
      setSuggestionsOpen(false);
      setActiveSuggestion(-1);
      setSuggestionStatus('idle');
    }, SUGGESTION_BLUR_CLOSE_MS);
  }

  async function executeLocate(
    payload: LocatePayload,
    source: 'address' | 'location',
  ): Promise<void> {
    closeSuggestionList();
    setFieldError(null);
    setLocationError(null);
    setState({ kind: 'loading', source });

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    const sequence = sequenceRef.current + 1;
    sequenceRef.current = sequence;

    try {
      const response = await fetch('/v1/locate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      let responsePayload: unknown = null;
      try {
        responsePayload = await response.json();
      } catch {
        responsePayload = null;
      }
      if (sequence !== sequenceRef.current) return;

      if (!response.ok) {
        const message =
          typeof responsePayload === 'object' &&
          responsePayload !== null &&
          'error' in responsePayload &&
          typeof (responsePayload as { error?: { message?: unknown } }).error?.message === 'string'
            ? (responsePayload as { error: { message: string } }).error.message
            : 'The service could not complete that check. Please try again.';
        setState({
          kind: 'error',
          message:
            response.status === 429
              ? 'Too many checks were made from your connection. Please wait a moment and try again.'
              : message,
          retryable: response.status === 429 || response.status >= 500,
        });
        return;
      }

      if (
        responsePayload === null ||
        typeof responsePayload !== 'object' ||
        !('outcome' in responsePayload) ||
        !('address' in responsePayload)
      ) {
        setState({
          kind: 'error',
          message: 'The service returned an unexpected response. Please try again.',
          retryable: true,
        });
        return;
      }

      const data = responsePayload as LocateResponse;
      setState({ kind: 'result', data });
      if (source === 'location') {
        setInput(data.address.matched ?? data.address.input);
      }
    } catch (error) {
      if (sequence !== sequenceRef.current) return;
      const aborted = error instanceof DOMException && error.name === 'AbortError';
      setState({
        kind: 'error',
        message: aborted
          ? 'The check took too long. Please try again.'
          : "We couldn't reach the service. Check your connection and try again.",
        retryable: true,
      });
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function runLocate(address: string): Promise<void> {
    closeSuggestionList();
    const validation = validateClientAddress(address);
    if (validation) {
      setFieldError(validation);
      setState({ kind: 'idle' });
      inputRef.current?.focus();
      return;
    }
    lastLocationRequestRef.current = null;
    await executeLocate({ address: address.trim() }, 'address');
  }

  async function locateCurrentPosition(location: { lat: number; lon: number }): Promise<void> {
    lastLocationRequestRef.current = location;
    await executeLocate({ location }, 'location');
  }

  async function handleUseCurrentLocation(): Promise<void> {
    if (busy) return;
    closeSuggestionList();
    setFieldError(null);
    setLocationError(null);
    lastLocationRequestRef.current = null;
    setLocating(true);

    let position: GeolocationPosition;
    try {
      position = await requestCurrentPosition();
    } catch (error) {
      setLocating(false);
      setLocationError(geolocationErrorMessage(error));
      inputRef.current?.focus();
      return;
    }
    setLocating(false);

    const { latitude, longitude } = position.coords;
    if (!isInNewZealand(latitude, longitude)) {
      setLocationError(
        'Your current location is outside New Zealand. Enter a New Zealand street address.',
      );
      inputRef.current?.focus();
      return;
    }

    setInput('Current location');
    await locateCurrentPosition({ lat: latitude, lon: longitude });
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (busy) return;
    if (input === 'Current location' && lastLocationRequestRef.current) {
      void executeLocate({ location: lastLocationRequestRef.current }, 'location');
      return;
    }
    void runLocate(input);
  }

  function chooseCandidate(address: string): void {
    setInput(address);
    setFieldError(null);
    void runLocate(address);
  }

  function retry(): void {
    const location = lastLocationRequestRef.current;
    if (location) {
      void executeLocate({ location }, 'location');
    } else {
      void runLocate(input);
    }
  }

  return (
    <section className="locator" aria-labelledby="locator-title">
      <div className="card form-card">
        <div className="card-heading-row">
          <h2 id="locator-title">Incident address</h2>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="address">Street address</label>
            <p id="address-help" className="help">
              {placeAutocompleteEnabled
                ? 'Start typing to choose a Google address suggestion, or enter the full address. Include the street number, street, suburb and city.'
                : 'Include the street number, street, suburb and city where possible, for example 1 Queen Street, Auckland Central, Auckland 1010.'}
            </p>
            <div className="address-row">
              <div className="autocomplete">
                <input
                  ref={inputRef}
                  id="address"
                  name="address"
                  type="text"
                  role={placeAutocompleteEnabled ? 'combobox' : undefined}
                  autoComplete={placeAutocompleteEnabled ? 'off' : 'street-address'}
                  aria-autocomplete={placeAutocompleteEnabled ? 'list' : undefined}
                  aria-haspopup={placeAutocompleteEnabled ? 'listbox' : undefined}
                  aria-expanded={placeAutocompleteEnabled ? showSuggestions : undefined}
                  aria-controls={
                    placeAutocompleteEnabled && showSuggestions ? SUGGESTION_LIST_ID : undefined
                  }
                  aria-activedescendant={
                    placeAutocompleteEnabled && showSuggestions && activeSuggestion >= 0
                      ? suggestionOptionId(activeSuggestion)
                      : undefined
                  }
                  placeholder="Start typing a New Zealand address"
                  maxLength={MAX_ADDRESS_LENGTH}
                  value={input}
                  onChange={(event) => handleAddressChange(event.target.value)}
                  onKeyDown={placeAutocompleteEnabled ? handleAddressKeyDown : undefined}
                  onFocus={placeAutocompleteEnabled ? clearSuggestionBlurTimer : undefined}
                  onBlur={placeAutocompleteEnabled ? handleAddressBlur : undefined}
                  aria-invalid={fieldError ? 'true' : undefined}
                  aria-describedby={[
                    'address-help',
                    fieldError ? 'address-error' : null,
                    placeAutocompleteEnabled ? 'address-suggestion-status' : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  disabled={busy}
                  required
                />
                {showSuggestions ? (
                  <SuggestionList
                    suggestions={suggestions}
                    activeIndex={activeSuggestion}
                    onActive={setActiveSuggestion}
                    onSelect={selectSuggestion}
                  />
                ) : null}
              </div>
              <button
                type="button"
                className="location-button"
                onClick={() => void handleUseCurrentLocation()}
                disabled={busy}
                aria-busy={locating || undefined}
                aria-describedby={locationError ? 'location-error' : undefined}
              >
                {locating ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <circle cx="12" cy="12" r="7" />
                    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                  </svg>
                )}
                {locating ? 'Locating…' : 'Use current location'}
              </button>
            </div>
            {locationError ? (
              <p id="location-error" className="field-error location-error" role="alert">
                {locationError}
              </p>
            ) : null}
            {placeAutocompleteEnabled ? (
              <p
                id="address-suggestion-status"
                className="suggestion-status"
                role="status"
                aria-live="polite"
              >
                {suggestionStatusText}
              </p>
            ) : null}
            {fieldError ? (
              <p id="address-error" className="field-error" role="alert">
                {fieldError}
              </p>
            ) : null}
          </div>

          <button type="submit" className="primary-button" disabled={busy}>
            {state.kind === 'loading' ? (
              <>
                <span className="spinner" aria-hidden="true" />
                {state.source === 'location' ? 'Checking location…' : 'Checking address…'}
              </>
            ) : (
              'Find repairers'
            )}
          </button>
        </form>
      </div>

      <div className="results" aria-live="polite" aria-busy={busy}>
        {state.kind === 'loading' ? (
          <div className="card state-card" role="status">
            <span className="spinner spinner-large" aria-hidden="true" />
            <div>
              <h2>
                {state.source === 'location'
                  ? 'Checking your current location…'
                  : 'Checking that address…'}
              </h2>
              <p>
                {state.source === 'location'
                  ? 'We are matching your location to New Zealand service zones.'
                  : 'We are matching the address to New Zealand service zones.'}
              </p>
            </div>
          </div>
        ) : null}

        {state.kind === 'error' ? (
          <div className="card state-card state-error" role="alert">
            <div>
              <p className="state-kicker">Service unavailable</p>
              <h2 ref={resultHeadingRef} tabIndex={-1} className="focus-heading">
                We couldn&apos;t complete the address check
              </h2>
              <p>{state.message}</p>
              {state.retryable ? (
                <button type="button" className="secondary-button" onClick={retry}>
                  Try again
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {state.kind === 'result' ? (
          <Result
            data={state.data}
            headingRef={resultHeadingRef}
            mapApiKey={googleMapsEmbedApiKey}
            onChooseCandidate={chooseCandidate}
          />
        ) : null}
      </div>
    </section>
  );
}

function Result({
  data,
  headingRef,
  mapApiKey,
  onChooseCandidate,
}: {
  data: LocateResponse;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mapApiKey: string | null;
  onChooseCandidate: (address: string) => void;
}) {
  const { address, location, zone, repairers, outcome } = data;
  const matched = address.status === 'MATCHED' && location !== null;
  const inputWasLocation = address.input === 'Current location';

  if (outcome === 'ADDRESS_NOT_FOUND') {
    return (
      <div className="card state-card state-muted">
        <div>
          <p className="state-kicker">No match</p>
          <h2 ref={headingRef} tabIndex={-1} className="focus-heading">
            We couldn&apos;t find that address
          </h2>
          <p>
            Check the street number, street, suburb and city, then try again. Only New Zealand
            addresses can be matched.
          </p>
        </div>
      </div>
    );
  }

  if (outcome === 'ADDRESS_AMBIGUOUS') {
    return (
      <div className="card state-card state-warning">
        <div>
          <p className="state-kicker">More than one match</p>
          <h2 ref={headingRef} tabIndex={-1} className="focus-heading">
            Which address did you mean?
          </h2>
          <p>Choose the address that matches where the incident happened.</p>
          <ul className="candidate-list">
            {(address.candidates ?? []).map((candidate) => (
              <li key={`${candidate.address}-${candidate.location.lat}-${candidate.location.lon}`}>
                <button
                  type="button"
                  className="candidate-button"
                  onClick={() => onChooseCandidate(candidate.address)}
                >
                  <span>{candidate.address}</span>
                  <span className="candidate-coords">
                    {candidate.location.lat.toFixed(4)}, {candidate.location.lon.toFixed(4)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const heading =
    outcome === 'MATCHED'
      ? inputWasLocation
        ? 'Repairers for this location'
        : 'Repairers for this address'
      : outcome === 'MANUAL_REFERRAL'
        ? 'Specialist referral needed'
        : 'Outside our repair service zones';

  return (
    <div className="card state-card result-card">
      <div className="result-header">
        <p className="state-kicker">
          {outcome === 'MATCHED'
            ? 'Match found'
            : outcome === 'MANUAL_REFERRAL'
              ? 'Manual referral'
              : 'No service zone'}
        </p>
        <h2 ref={headingRef} tabIndex={-1} className="focus-heading">
          {heading}
        </h2>

        {outcome === 'MATCHED' && zone ? (
          <p>
            {inputWasLocation ? 'This location' : 'This address'} is in <strong>{zone.name}</strong>{' '}
            <span className="pill">{zone.id}</span>.
          </p>
        ) : null}
        {outcome === 'OUTSIDE' ? (
          <p>
            {inputWasLocation ? 'This location' : 'This address'} is not in a current repair service
            zone. A claims handler will review the claim.
          </p>
        ) : null}
        {outcome === 'MANUAL_REFERRAL' ? (
          <p>
            {inputWasLocation ? 'This location' : 'This address'} is in an excluded precinct. Our
            specialist team will review it rather than offering an automated repairer match.
          </p>
        ) : null}
      </div>

      {matched ? (
        <>
          <dl className="facts">
            <div>
              <dt>{inputWasLocation ? 'Matched location' : 'Matched address'}</dt>
              <dd>{address.matched}</dd>
            </div>
            <div>
              <dt>Coordinates</dt>
              <dd className="mono">
                {location.lat.toFixed(5)}, {location.lon.toFixed(5)}
              </dd>
            </div>
            <div>
              <dt>Service zone</dt>
              <dd>
                {outcome === 'MATCHED' && zone
                  ? `${zone.name} (${zone.id})`
                  : outcome === 'MANUAL_REFERRAL'
                    ? 'Excluded precinct — specialist team'
                    : 'Outside service zones'}
              </dd>
            </div>
          </dl>

          {mapApiKey ? (
            <MapEmbed
              apiKey={mapApiKey}
              lat={location.lat}
              lon={location.lon}
              label={address.matched ?? 'the matched address'}
            />
          ) : null}
        </>
      ) : null}

      {outcome === 'MATCHED' ? (
        <section aria-labelledby="repairers-heading" className="repairers-section">
          <h3 id="repairers-heading">Recommended repairers</h3>
          {repairers.length === 0 ? (
            <p>
              No approved repairer is currently available for this zone. A claims handler will
              follow up.
            </p>
          ) : (
            <ol className="repairer-list">
              {repairers.map((repairer) => (
                <li key={repairer.id} className="repairer">
                  <div>
                    <p className="repairer-name">{repairer.name}</p>
                    <p className="repairer-id">Repairer {repairer.id}</p>
                  </div>
                  <p className="repairer-distance">
                    <span>{formatDistance(repairer.distanceKm)}</span>
                    <span className="sr-only"> from the incident</span>
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );
}
