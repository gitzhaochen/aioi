import Locator from '@/components/Locator';
import Icon from '@/components/Icon';
import { readConfig } from '@/lib/server/config';

// Configuration is inlined at build time by next.config.ts. The browser map key
// is intentionally browser-visible; the Places key stays in server code.
export const dynamic = 'force-dynamic';

export default function HomePage() {
  const config = readConfig();

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 2 20 6.5v11L12 22 4 17.5v-11L12 2Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="12" r="3" fill="currentColor" />
              </svg>
            </span>
            <span className="brand-text">
              <span className="brand-name">AIOI online service</span>
              <span className="brand-subtitle">Claim location and approved repairer matching</span>
            </span>
          </div>

          <span className="nz-badge">
            <Icon name="globe" size={15} />
            New Zealand
          </span>
        </div>
      </header>

      <main id="main" className="page-shell">
        <div className="page-intro">
          <h1 className="page-title">Check your incident location</h1>
          <p className="page-lede">
            Enter the New Zealand street address where the incident happened to confirm your service
            zone and view up to three nearby approved repairers.
          </p>
        </div>

        <Locator
          googleMapsApiKey={config.googleMapsApiKey}
          placeAutocompleteEnabled={config.placeAutocompleteEnabled}
        />
      </main>

      <footer className="site-footer">
        <p>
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
        {config.placeAutocompleteEnabled ? (
          <p>Address suggestions are powered by Google Maps. Address queries are sent to Google.</p>
        ) : null}
        {config.googleMapsApiKey ? (
          <p>
            The result map is powered by Google Maps and sends incident and repairer locations to
            Google.
          </p>
        ) : null}
        <p>This service does not save addresses or current-location coordinates.</p>
      </footer>
    </>
  );
}
