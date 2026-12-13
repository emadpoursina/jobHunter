import { Link } from 'react-router-dom';
import StatusBadge from './StatusBadge.jsx';

// Human labels for Appendix A enum values shown in the Jobs list.
export const FIT_LABELS = {
  strong: 'Strong',
  good: 'Good',
  maybe: 'Maybe',
  weak: 'Weak',
  no: 'No',
};

export const CHANNEL_LABELS = {
  email: 'Email',
  linkedin_dm: 'LinkedIn DM',
  form: 'Form',
  bale: 'Bale',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  other: 'Other',
};

export const CLOSE_REASON_LABELS = {
  skipped: 'Skipped',
  duplicate: 'Duplicate',
  scam: 'Scam',
  not_a_vacancy: 'Not a vacancy',
  expired: 'Expired',
  no_response: 'No response',
};

// Return CSS class for match score colour bands
export function matchScoreClass(score) {
  if (score == null || score === '') return 'score-muted';
  if (score >= 70) return 'score-high';
  if (score >= 50) return 'score-mid';
  return 'score-low';
}

// Render visa sponsorship as a small badge when present
function VisaBadge({ visa }) {
  if (!visa) return null;

  const normalized = String(visa).toLowerCase();
  let className = 'visa-neutral';
  if (normalized === 'yes' || normalized === 'likely') className = 'visa-yes';
  if (normalized === 'no' || normalized === 'unlikely') className = 'visa-no';

  return <span className={`visa-badge ${className}`}>{visa}</span>;
}

// Compact job summary row for the Jobs list. Pipeline status is intentionally
// not shown here (FR-010); the tracker stage is the user-facing state.
export default function JobCard({ job, selected = false, onToggleSelect, selectDisabled = false }) {
  const scoreClass = matchScoreClass(job.matchScore);

  return (
    <article
      className={`job-card${job.due ? ' job-card-due' : ''}${selected ? ' job-card-selected' : ''}`}
    >
      {onToggleSelect && (
        <label className="job-card-select" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={selected}
            disabled={selectDisabled}
            onChange={() => onToggleSelect(job.id)}
            aria-label={`Select ${job.title || 'job'}`}
          />
        </label>
      )}

      <div className="job-card-main">
        <div className="job-card-header">
          <h2 className="job-card-title">{job.title || 'Untitled role'}</h2>
          <div className="job-card-badges">
            <StatusBadge status={job.applicationStage} variant="stage" />
            <VisaBadge visa={job.visaSponsorship} />
            {job.due && <span className="due-mark">Due follow-up</span>}
          </div>
        </div>

        <p className="job-card-meta">
          {[job.company, job.location].filter(Boolean).join(' · ') || 'Unknown company'}
        </p>

        <dl className="job-card-tracker">
          <div>
            <dt>Company</dt>
            <dd>{job.company || '—'}</dd>
          </div>
          <div>
            <dt>Fit</dt>
            <dd>{FIT_LABELS[job.fit] ?? '—'}</dd>
          </div>
          <div>
            <dt>Channel</dt>
            <dd>{CHANNEL_LABELS[job.channel] ?? '—'}</dd>
          </div>
          <div>
            <dt>Follow-up</dt>
            <dd>{job.followUpDate || '—'}</dd>
          </div>
          <div>
            <dt>Sent</dt>
            <dd>
              {job.sentDate || '—'}
              {job.sentDateApproximate ? ' (approx.)' : ''}
            </dd>
          </div>
        </dl>

        <div className="job-card-footer">
          <span className="job-card-source">{job.source}</span>
          {job.countryCode && (
            <span className="job-card-country">{job.countryCode}</span>
          )}
          <span className={`match-score ${scoreClass}`}>
            {job.matchScore != null ? `${job.matchScore}% match` : 'No score'}
          </span>
        </div>
      </div>

      <Link to={`/jobs/${job.id}`} className="btn btn-view">
        View
      </Link>
    </article>
  );
}
