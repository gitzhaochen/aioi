'use client';

import { useEffect, useRef, useState } from 'react';
import type { LocateResponse } from '@/lib/api-types';

interface LocatorProps {
  googleMapsEmbedApiKey: string | null;
}

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'result'; data: LocateResponse }
  | { kind: 'error'; message: string; retryable: boolean };

const EXAMPLE_ADDRESS = '1 Queen Street, Auckland Central, Auckland 1010';
const MAX_ADDRESS_LENGTH = 200;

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

export default function Locator({ googleMapsEmbedApiKey }: LocatorProps) {
  const [input, setInput] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [state, setState] = useState<ViewState>({ kind: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const sequenceRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  const loading = state.kind === 'loading';

  useEffect(() => {
    if (state.kind === 'result' || state.kind === 'error') {
      resultHeadingRef.current?.focus();
    }
  }, [state]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  async function runLocate(address: string): Promise<void> {
    const validation = validateClientAddress(address);
    if (validation) {
      setFieldError(validation);
      setState({ kind: 'idle' });
      inputRef.current?.focus();
      return;
    }

    setFieldError(null);
    setState({ kind: 'loading' });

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
        body: JSON.stringify({ address: address.trim() }),
        signal: controller.signal,
      });

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (sequence !== sequenceRef.current) return;

      if (!response.ok) {
        const message =
          typeof payload === 'object' &&
          payload !== null &&
          'error' in payload &&
          typeof (payload as { error?: { message?: unknown } }).error?.message === 'string'
            ? (payload as { error: { message: string } }).error.message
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
        payload === null ||
        typeof payload !== 'object' ||
        !('outcome' in payload) ||
        !('address' in payload)
      ) {
        setState({
          kind: 'error',
          message: 'The service returned an unexpected response. Please try again.',
          retryable: true,
        });
        return;
      }

      setState({ kind: 'result', data: payload as LocateResponse });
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

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (loading) return;
    void runLocate(input);
  }

  function useExample(): void {
    setInput(EXAMPLE_ADDRESS);
    setFieldError(null);
    inputRef.current?.focus();
  }

  function chooseCandidate(address: string): void {
    setInput(address);
    setFieldError(null);
    void runLocate(address);
  }

  function retry(): void {
    void runLocate(input);
  }

  return (
    <section className="locator" aria-labelledby="locator-title">
      <div className="card form-card">
        <div className="card-heading-row">
          <h2 id="locator-title">Incident address</h2>
          <button type="button" className="text-button" onClick={useExample} disabled={loading}>
            Use example address
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="address">Street address</label>
            <p id="address-help" className="help">
              Include the street number, street, suburb and city where possible, for example 1 Queen
              Street, Auckland Central, Auckland 1010.
            </p>
            <input
              ref={inputRef}
              id="address"
              name="address"
              type="text"
              autoComplete="street-address"
              placeholder="Start typing a New Zealand address"
              maxLength={MAX_ADDRESS_LENGTH}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                if (fieldError) setFieldError(null);
              }}
              aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby={fieldError ? 'address-help address-error' : 'address-help'}
              disabled={loading}
              required
            />
            {fieldError ? (
              <p id="address-error" className="field-error" role="alert">
                {fieldError}
              </p>
            ) : null}
          </div>

          <button type="submit" className="primary-button" disabled={loading}>
            {loading ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Checking address…
              </>
            ) : (
              'Find repairers'
            )}
          </button>
        </form>
      </div>

      <div className="results" aria-live="polite" aria-busy={loading}>
        {state.kind === 'loading' ? (
          <div className="card state-card" role="status">
            <span className="spinner spinner-large" aria-hidden="true" />
            <div>
              <h2>Checking that address…</h2>
              <p>We are matching the address to New Zealand service zones.</p>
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
      ? 'Repairers for this address'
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
            This address is in <strong>{zone.name}</strong> <span className="pill">{zone.id}</span>.
          </p>
        ) : null}
        {outcome === 'OUTSIDE' ? (
          <p>
            This address is not in a current repair service zone. A claims handler will review the
            claim.
          </p>
        ) : null}
        {outcome === 'MANUAL_REFERRAL' ? (
          <p>
            This address is in an excluded precinct. Our specialist team will review it rather than
            offering an automated repairer match.
          </p>
        ) : null}
      </div>

      {matched ? (
        <>
          <dl className="facts">
            <div>
              <dt>Matched address</dt>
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
