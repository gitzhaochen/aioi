import Locator from '@/components/Locator';
import { readConfig } from '@/lib/server/config';

// Configuration is inlined at build time by next.config.ts. The browser map key
// is intentionally browser-visible; the Places key stays in server code.
export const dynamic = 'force-dynamic';

export default function HomePage() {
  const config = readConfig();

  return (
    <main id="main" className="page">
      <header className="hero">
        <div className="hero-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="28" height="28" focusable="false">
            <path
              d="M16 3c-4.4 0-8 3.6-8 8 0 6 8 18 8 18s8-12 8-18c0-4.4-3.6-8-8-8Zm0 10.8a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6Z"
              fill="currentColor"
            />
          </svg>
        </div>
        <div>
          <p className="eyebrow">Claims · New Zealand</p>
          <h1>Find repairers for an incident address</h1>
          <p className="lede">
            Start typing a New Zealand street address to find its repair service zone and the
            nearest approved repairers.
          </p>
        </div>
      </header>

      <Locator
        googleMapsApiKey={config.googleMapsApiKey}
        placeAutocompleteEnabled={config.placeAutocompleteEnabled}
      />

      <footer className="footer">
        <p>
          {config.placeAutocompleteEnabled
            ? 'Address suggestions are powered by Google Maps. '
            : ''}
          Address lookup uses{' '}
          <a href="https://data.linz.govt.nz/layer/123113-nz-addresses/" rel="noreferrer">
            LINZ NZ Addresses
          </a>{' '}
          (
          <a href="https://creativecommons.org/licenses/by/4.0/" rel="noreferrer">
            CC BY 4.0
          </a>
          ). Service zones and repairer data are supplied reference data.
        </p>
        {config.googleMapsApiKey ? (
          <p>
            The result map is powered by Google Maps and sends the matched incident and repairer
            locations to Google.
          </p>
        ) : null}
        <p>
          This service does not save addresses or current-location coordinates to a database or
          application log.
        </p>
      </footer>
    </main>
  );
}
