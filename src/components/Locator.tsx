'use client';

import { useEffect, useRef, useState } from 'react';
import type { AddressSuggestion, LocateResponse } from '@/lib/api-types';
import { isInNewZealand } from '@/lib/domain/geo';
import Icon from './Icon';
import LocateResult from './LocateResult';

interface LocatorProps {
  googleMapsApiKey: string | null;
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
  if (value.length === 0) return 'Enter a New Zealand street address to check your service zone.';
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

function IdleCard() {
  return (
    <div className="surface-card idle-card">
      <span className="idle-icon" aria-hidden="true">
        <Icon name="pin" size={22} />
      </span>
      <div>
        <h2 className="idle-title">Start with the incident address</h2>
        <p className="idle-text">
          Enter a street address or use your current location. We&apos;ll confirm the service zone
          and show up to three nearby approved repairers.
        </p>
      </div>
    </div>
  );
}

function LoadingCard({ source }: { source: 'address' | 'location' }) {
  return (
    <div className="surface-card state-card loading-card" role="status" aria-busy="true">
      <div className="state-row">
        <span className="spinner spinner-large" aria-hidden="true" />
        <div>
          <h2 className="state-title">
            {source === 'location'
              ? 'Checking your current location'
              : 'Checking address and service zones'}
          </h2>
          <p className="state-text">
            {source === 'location'
              ? 'Matching your location to service zones and ranking nearby approved repairers…'
              : 'Geocoding the New Zealand address and ranking nearby approved repairers…'}
          </p>
        </div>
      </div>
      <div className="skeleton-stack" aria-hidden="true">
        <div className="skeleton-line skeleton-three-quarters" />
        <div className="skeleton-line skeleton-half" />
        <div className="skeleton-block" />
        <div className="skeleton-block" />
      </div>
    </div>
  );
}

function ErrorCard({
  message,
  retryable,
  onRetry,
}: {
  message: string;
  retryable: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="surface-card state-card" role="alert">
      <div className="alert alert-error">
        <Icon name="cloudOff" size={22} className="alert-icon" />
        <div>
          <h2 className="alert-title">Location service unavailable</h2>
          <p className="alert-text">{message}</p>
        </div>
      </div>
      {retryable ? (
        <div className="state-actions">
          <button type="button" className="button button-primary" onClick={onRetry}>
            Retry lookup
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function Locator({ googleMapsApiKey, placeAutocompleteEnabled }: LocatorProps) {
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

  function handleClearAddress(): void {
    setInput('');
    setFieldError(null);
    setLocationError(null);
    lastLocationRequestRef.current = null;
    closeSuggestionList();
    inputRef.current?.focus();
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

  function tryAnotherAddress(): void {
    setFieldError(null);
    setLocationError(null);
    closeSuggestionList();
    inputRef.current?.focus();
    inputRef.current?.select();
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
      <div className="surface-card lookup-card">
        <div className="lookup-header">
          <h2 id="locator-title" className="lookup-title">
            Incident address
          </h2>
        </div>

        <form className="lookup-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="address" className="field-label">
              New Zealand street address
            </label>
            <div className="field-row">
              <div className="autocomplete">
                <span className="input-icon" aria-hidden="true">
                  <Icon name="pin" size={20} />
                </span>
                <input
                  ref={inputRef}
                  id="address"
                  name="address"
                  type="text"
                  className="address-input"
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
                  placeholder="e.g. 1 Queen Street, Auckland Central, Auckland 1010"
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
                    locationError ? 'location-error' : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  disabled={busy}
                  required
                />
                {input.length > 0 ? (
                  <button
                    type="button"
                    className="clear-button"
                    aria-label="Clear street address"
                    onClick={handleClearAddress}
                  >
                    <Icon name="close" size={18} />
                  </button>
                ) : null}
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
                className="button button-secondary field-location-button"
                onClick={() => void handleUseCurrentLocation()}
                disabled={busy}
                aria-busy={locating || undefined}
                aria-label={locating ? 'Locating your current location' : 'Use current location'}
                aria-describedby={locationError ? 'location-error' : undefined}
              >
                {locating ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <Icon name="locate" size={16} />
                )}
                <span className="field-location-label">
                  {locating ? 'Locating…' : 'Use current location'}
                </span>
              </button>
            </div>

            <p id="address-help" className="field-help">
              {placeAutocompleteEnabled
                ? 'Start typing to choose a Google address suggestion, or enter the full address. Include street number, street name, and suburb or city.'
                : 'Include street number, street name, and suburb or city.'}
            </p>
            {placeAutocompleteEnabled ? (
              <p
                id="address-suggestion-status"
                className="field-status"
                role="status"
                aria-live="polite"
              >
                {suggestionStatusText}
              </p>
            ) : null}
            {fieldError ? (
              <p id="address-error" className="field-error" role="alert">
                <Icon name="error" size={16} />
                {fieldError}
              </p>
            ) : null}
            {locationError ? (
              <p id="location-error" className="field-error" role="alert">
                <Icon name="error" size={16} />
                {locationError}
              </p>
            ) : null}
          </div>
          <button type="submit" className="button button-primary lookup-submit" disabled={busy}>
            {state.kind === 'loading' ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <Icon name="search" size={20} />
            )}
            {state.kind === 'loading'
              ? state.source === 'location'
                ? 'Checking location…'
                : 'Checking address…'
              : 'Find approved repairers'}
          </button>
        </form>
      </div>

      <section
        id="results-region"
        className="results-region"
        aria-live="polite"
        aria-busy={busy}
        aria-labelledby="results-heading"
      >
        <h2 id="results-heading" ref={resultHeadingRef} tabIndex={-1} className="sr-only">
          Location matching results
        </h2>

        {state.kind === 'idle' ? <IdleCard /> : null}
        {state.kind === 'loading' ? <LoadingCard source={state.source} /> : null}
        {state.kind === 'error' ? (
          <ErrorCard message={state.message} retryable={state.retryable} onRetry={retry} />
        ) : null}
        {state.kind === 'result' ? (
          <LocateResult
            key={state.data.requestId}
            data={state.data}
            mapApiKey={googleMapsApiKey}
            onChooseCandidate={chooseCandidate}
            onTryAnother={tryAnotherAddress}
          />
        ) : null}
      </section>
    </section>
  );
}
