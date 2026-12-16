'use client';

import { useEffect, useRef, useState } from 'react';
import type { LocateRepairer } from '@/lib/api-types';
import type { LatLon } from '@/lib/domain/types';

type GoogleMaps = typeof google.maps;
type GoogleMapsWindow = Window & {
  google?: { maps: GoogleMaps };
  gm_authFailure?: () => void;
};

let mapsLoad: Promise<GoogleMaps> | null = null;

function loadedMaps(): GoogleMaps | undefined {
  return (window as GoogleMapsWindow).google?.maps;
}

function documentNonce(): string | undefined {
  return document.querySelector('script[nonce]')?.getAttribute('nonce') ?? undefined;
}

function loadGoogleMaps(apiKey: string): Promise<GoogleMaps> {
  const existing = loadedMaps();
  if (existing) return Promise.resolve(existing);
  if (mapsLoad) return mapsLoad;

  mapsLoad = new Promise<GoogleMaps>((resolve, reject) => {
    const nonce = documentNonce();
    const callbackName = `__aioiMapsReady${Math.random().toString(36).slice(2)}`;
    const callbackHost = window as unknown as Record<string, unknown>;
    let settled = false;
    let timeout = 0;

    const cleanup = (): void => {
      window.clearTimeout(timeout);
      delete callbackHost[callbackName];
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      mapsLoad = null;
      reject(error);
    };
    const succeed = (): void => {
      if (settled) return;
      const maps = loadedMaps();
      if (!maps) {
        fail(new Error('Google Maps JavaScript API did not initialise.'));
        return;
      }
      settled = true;
      cleanup();
      resolve(maps);
    };

    timeout = window.setTimeout(
      () => fail(new Error('Google Maps JavaScript API timed out.')),
      15_000,
    );
    callbackHost[callbackName] = succeed;

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      apiKey,
    )}&v=weekly&language=en&callback=${encodeURIComponent(callbackName)}`;
    if (nonce) script.nonce = nonce;
    script.onerror = () => fail(new Error('Google Maps JavaScript API failed to load.'));
    document.head.appendChild(script);
  });

  return mapsLoad;
}

interface ResultMapProps {
  apiKey: string;
  addressLabel: string;
  addressLocation: LatLon;
  repairers: LocateRepairer[];
}

export default function ResultMap({
  apiKey,
  addressLabel,
  addressLocation,
  repairers,
}: ResultMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    let authFailed = false;
    const win = window as GoogleMapsWindow;
    const previousAuthFailure = win.gm_authFailure;
    let authFailureHandler: (() => void) | null = null;

    setStatus('loading');
    loadGoogleMaps(apiKey)
      .then((maps) => {
        if (cancelled) return;

        authFailureHandler = () => {
          authFailed = true;
          if (!cancelled) setStatus('error');
        };
        win.gm_authFailure = authFailureHandler;

        const map = new maps.Map(container, {
          center: { lat: addressLocation.lat, lng: addressLocation.lon },
          zoom: 15,
          maxZoom: 16,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
          gestureHandling: 'cooperative',
        });
        const bounds = new maps.LatLngBounds();
        const incident = { lat: addressLocation.lat, lng: addressLocation.lon };
        bounds.extend(incident);
        new maps.Marker({
          map,
          position: incident,
          label: 'A',
          title: `Incident address: ${addressLabel}`,
        });

        repairers.forEach((repairer, index) => {
          const position = { lat: repairer.location.lat, lng: repairer.location.lon };
          bounds.extend(position);
          new maps.Marker({
            map,
            position,
            label: String(index + 1),
            title: `${index + 1}. ${repairer.name} (${repairer.distanceKm.toFixed(2)} km)`,
          });
        });

        if (repairers.length === 0) {
          map.setCenter(incident);
          map.setZoom(15);
        } else {
          map.fitBounds(bounds, 36);
        }
        if (!authFailed) setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });

    return () => {
      cancelled = true;
      if (authFailureHandler && win.gm_authFailure === authFailureHandler) {
        win.gm_authFailure = previousAuthFailure;
      }
      container.replaceChildren();
    };
  }, [apiKey, addressLabel, addressLocation.lat, addressLocation.lon, repairers]);

  const repairerRange =
    repairers.length === 0 ? null : repairers.length === 1 ? '1' : `1–${repairers.length}`;

  return (
    <figure
      className="map-figure"
      aria-label={`Map showing the incident address and ${repairers.length} recommended repairers`}
    >
      <div className="map-frame">
        <div
          ref={containerRef}
          className={`map-canvas${status === 'error' ? ' map-canvas-hidden' : ''}`}
        />
        {status === 'loading' ? (
          <div className="map-overlay" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading map…
          </div>
        ) : null}
        {status === 'error' ? (
          <div className="map-overlay map-overlay-error" role="alert">
            Map temporarily unavailable.
          </div>
        ) : null}
      </div>
      <figcaption className="map-caption">
        <strong>A</strong> = incident address
        {repairerRange ? (
          <>
            ; <strong>{repairerRange}</strong> = recommended repairers
          </>
        ) : null}
        .
      </figcaption>
    </figure>
  );
}
