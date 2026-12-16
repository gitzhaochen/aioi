'use client';

import type { LocateRepairer, LocateResponse } from '@/lib/api-types';
import Icon from './Icon';
import ResultMap from './ResultMap';

interface LocateResultProps {
  data: LocateResponse;
  mapApiKey: string | null;
  onChooseCandidate: (address: string) => void;
  onTryAnother: () => void;
}

function formatDistance(distanceKm: number): string {
  return `${distanceKm.toFixed(1)} km`;
}

function formatLocation(location: { lat: number; lon: number }): string {
  return `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;
}

function DetailGrid({
  addressLabel,
  location,
  status,
}: {
  addressLabel: string;
  location: { lat: number; lon: number } | null;
  status?: string;
}) {
  return (
    <dl className="detail-grid">
      <div>
        <dt className="detail-label">Matched address</dt>
        <dd className="detail-value">{addressLabel}</dd>
      </div>
      {location ? (
        <div>
          <dt className="detail-label">Coordinates (WGS 84)</dt>
          <dd className="detail-value mono">{formatLocation(location)}</dd>
        </div>
      ) : null}
      {status ? (
        <div>
          <dt className="detail-label">Status</dt>
          <dd className="detail-value mono">{status}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function RepairerCard({ repairer, index }: { repairer: LocateRepairer; index: number }) {
  return (
    <li className="repairer-card">
      <div className="repairer-main">
        <div className="repairer-title-row">
          <span className="repairer-index" aria-hidden="true">
            {index + 1}
          </span>
          <span className="repairer-name">{repairer.name}</span>
          <span className="repairer-id">{repairer.id}</span>
        </div>
        <p className="repairer-meta">
          {repairer.phone ? `${repairer.phone} · ` : ''}
          Capacity: {repairer.weeklyCapacity} jobs/week
        </p>
      </div>
      <span className="repairer-distance">{formatDistance(repairer.distanceKm)}</span>
    </li>
  );
}

function AmbiguousResult({
  data,
  onChooseCandidate,
}: Pick<LocateResultProps, 'data' | 'onChooseCandidate'>) {
  const candidates = data.address.candidates ?? [];
  return (
    <div className="surface-card state-card">
      <div className="alert alert-warning" role="alert">
        <Icon name="help" size={22} className="alert-icon" />
        <div>
          <h2 className="alert-title">Address could not be uniquely confirmed</h2>
          <p className="alert-text">
            Multiple New Zealand locations match your entry. Select a suggested address below to
            continue.
          </p>
        </div>
      </div>

      {candidates.length > 0 ? (
        <div className="candidate-section">
          <span className="detail-label">Did you mean:</span>
          <div className="candidate-list">
            {candidates.map((candidate) => (
              <button
                key={`${candidate.address}-${candidate.location.lat}-${candidate.location.lon}`}
                type="button"
                className="candidate-button"
                onClick={() => onChooseCandidate(candidate.address)}
              >
                <span>{candidate.address}</span>
                <Icon name="arrowRight" size={18} />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="empty-inline">Try a more complete address or refine your search.</p>
      )}
    </div>
  );
}

export default function LocateResult({
  data,
  mapApiKey,
  onChooseCandidate,
  onTryAnother,
}: LocateResultProps) {
  const { address, location, zone, repairers, outcome } = data;

  if (outcome === 'ADDRESS_NOT_FOUND') {
    return (
      <div className="surface-card state-card">
        <div className="alert alert-warning" role="alert">
          <Icon name="help" size={22} className="alert-icon" />
          <div>
            <h2 className="alert-title">Address not found</h2>
            <p className="alert-text">
              We couldn&apos;t confirm that New Zealand address. Check the street number, street,
              suburb and city, then try again.
            </p>
          </div>
        </div>
        <div className="state-actions">
          <button type="button" className="button button-secondary" onClick={onTryAnother}>
            Try another address
          </button>
        </div>
      </div>
    );
  }

  if (outcome === 'ADDRESS_AMBIGUOUS') {
    return <AmbiguousResult data={data} onChooseCandidate={onChooseCandidate} />;
  }

  const matchedAddress = address.matched ?? address.input;

  if (outcome === 'OUTSIDE') {
    return (
      <div className="surface-card state-card">
        <div className="alert alert-info" role="alert">
          <Icon name="compassOff" size={22} className="alert-icon" />
          <div>
            <h2 className="alert-title">Outside all service zones</h2>
            <p className="alert-text">
              We matched this address, but it lies outside our active New Zealand repair service
              zones. Our claims team will arrange an out-of-zone assessment.
            </p>
          </div>
        </div>
        <DetailGrid addressLabel={matchedAddress} location={location} />
        <div className="state-actions">
          <button type="button" className="button button-secondary" onClick={onTryAnother}>
            Try another address
          </button>
        </div>
      </div>
    );
  }

  if (outcome === 'MANUAL_REFERRAL') {
    return (
      <div className="surface-card state-card">
        <div className="alert alert-warning" role="alert">
          <Icon name="assignmentLate" size={22} className="alert-icon" />
          <div>
            <h2 className="alert-title">Manual referral required</h2>
            <p className="alert-text">
              This location falls inside an excluded area within a service zone and cannot be
              auto-assigned. A claims handler will review your claim and confirm a repairer.
            </p>
          </div>
        </div>
        <DetailGrid addressLabel={matchedAddress} location={null} status={outcome} />
        <div className="state-actions">
          <button type="button" className="button button-secondary" onClick={onTryAnother}>
            Try another address
          </button>
        </div>
      </div>
    );
  }

  const zoneName = zone?.name ?? 'Service zone';

  return (
    <div className="result-stack">
      <article className="surface-card result-summary">
        <header className="summary-header">
          <div>
            <div className="summary-badges">
              <span className="badge badge-success">
                <Icon name="checkCircle" size={15} />
                Zone matched
              </span>
              {zone?.id ? <span className="badge badge-zone">{zone.id}</span> : null}
            </div>
            <h3 className="zone-name">{zoneName}</h3>
          </div>
          <div className="confidence">
            <span className="confidence-label">Match confidence</span>
            <span className="confidence-value">{address.confidence.toFixed(2)}</span>
          </div>
        </header>

        <DetailGrid addressLabel={matchedAddress} location={location} />
      </article>

      {mapApiKey && location ? (
        <ResultMap
          apiKey={mapApiKey}
          addressLabel={matchedAddress}
          addressLocation={location}
          repairers={repairers}
        />
      ) : null}

      <section className="surface-card repairers-panel" aria-labelledby="recommended-repairers">
        <div className="repairers-header">
          <h3 id="recommended-repairers" className="repairers-title">
            Recommended approved repairers
          </h3>
          <span className="repairers-count">
            {repairers.length === 0 ? 'No active matches' : `${repairers.length} nearest active`}
          </span>
        </div>

        {repairers.length === 0 ? (
          <p className="empty-inline">
            No approved repairer is currently available for this zone. A claims handler will follow
            up.
          </p>
        ) : (
          <ol className="repairer-list">
            {repairers.map((repairer, index) => (
              <RepairerCard key={repairer.id} repairer={repairer} index={index} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
