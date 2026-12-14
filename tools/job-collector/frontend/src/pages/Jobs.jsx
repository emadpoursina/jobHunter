import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { describeChange } from '../changeSummary.js';
import JobCard, { CHANNEL_LABELS, FIT_LABELS } from '../components/JobCard.jsx';
import { APPLICATION_STAGE_OPTIONS } from '../components/StatusBadge.jsx';

const STAGE_OPTIONS = [
  { value: '', label: 'All stages' },
  ...APPLICATION_STAGE_OPTIONS,
];

const FIT_OPTIONS = [
  { value: '', label: 'All fits' },
  ...Object.entries(FIT_LABELS).map(([value, label]) => ({ value, label })),
];

const CHANNEL_OPTIONS = [
  { value: '', label: 'All channels' },
  ...Object.entries(CHANNEL_LABELS).map(([value, label]) => ({ value, label })),
];

const SOURCE_OPTIONS = [
  { value: '', label: 'All sources' },
  { value: 'manual', label: 'Manual' },
  // Rows the agent tools add (add_application stamps source "agent"), so the
  // source filter can show them instead of dropping them from every option.
  { value: 'agent', label: 'Agent' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'indeed', label: 'Indeed' },
  { value: 'germantechjobs', label: 'GermanTechJobs' },
  { value: 'hiringcafe', label: 'HiringCafe' },
  { value: 'uk', label: 'UK (HiringCafe)' },
  { value: 'ireland', label: 'Ireland (HiringCafe)' },
];

const SORT_OPTIONS = [
  { value: 'follow_up_date', label: 'Follow-up date' },
  { value: 'sent_date', label: 'Sent date' },
  { value: 'score', label: 'Match score' },
  { value: 'date', label: 'Date collected' },
];

const BULK_ACTIONS = [
  { id: 'remove', label: 'Remove', danger: true },
  { id: 'rejected', label: 'Stage: rejected' },
  { id: 'applied', label: 'Mark applied (sent)' },
  { id: 'neutral', label: 'Reset collector status' },
  { id: 'cv', label: 'Generate CV' },
];

const PAGE_SIZE_OPTIONS = [20, 50, 100];
const DEFAULT_PAGE_SIZE = 20;

// Sort jobs client-side by match score or collection date
function sortJobs(jobs, sortBy) {
  const copy = [...jobs];

  // follow_up_date / sent_date are sorted server-side with nulls last.
  if (sortBy === 'follow_up_date' || sortBy === 'sent_date') return copy;

  if (sortBy === 'date') {
    copy.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    return copy;
  }

  copy.sort((a, b) => {
    const scoreA = a.matchScore ?? -1;
    const scoreB = b.matchScore ?? -1;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  return copy;
}

// Run one bulk action against a single job id via existing APIs
async function applyBulkAction(id, action) {
  if (action === 'remove') return api.deleteJob(id);
  if (action === 'cv') return api.generateCv(id);
  if (action === 'applied') return api.markApplied(id);
  if (action === 'rejected') return api.updateJob(id, { applicationStage: 'rejected' });
  if (action === 'neutral') return api.updateJob(id, { status: 'neutral' });
  return api.updateJob(id, { status: action });
}

// Human label for a recently deleted application
function deletedLabel(entry) {
  const parts = [entry.company, entry.title].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : `Application #${entry.jobId}`;
}

export default function Jobs() {
  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState([]);
  const [alert, setAlert] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [recentDeletes, setRecentDeletes] = useState([]);
  const [undoingDeleteId, setUndoingDeleteId] = useState(null);
  // The newer change that refused an undo-delete, kept on screen after the alert fades
  const [undoConflict, setUndoConflict] = useState(null);
  const [followUpProposal, setFollowUpProposal] = useState(null);
  const [savingFollowUp, setSavingFollowUp] = useState(false);

  const [stageFilter, setStageFilter] = useState('');
  const [fitFilter, setFitFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [missingFollowUp, setMissingFollowUp] = useState(false);
  const [sourceFilter, setSourceFilter] = useState('');
  const [countryFilter, setCountryFilter] = useState('');
  const [sortBy, setSortBy] = useState('follow_up_date');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  // Show a dismissible alert for 5 seconds
  const showAlert = useCallback((message, type = 'err') => {
    setAlert({ message, type });
    const timer = setTimeout(() => setAlert(null), 5000);
    return () => clearTimeout(timer);
  }, []);

  // Load jobs from the API using current filter selections
  const loadJobs = useCallback(async () => {
    try {
      const filters = { sort: sortBy };
      if (stageFilter) filters.application_stage = stageFilter;
      if (fitFilter) filters.fit = fitFilter;
      if (channelFilter) filters.channel = channelFilter;
      if (missingFollowUp) filters.missing_follow_up = true;
      if (sourceFilter) filters.source = sourceFilter;
      if (countryFilter) filters.country_code = countryFilter;

      const { jobs: data } = await api.getJobs(filters);
      setJobs(data ?? []);
    } catch (err) {
      showAlert(err.message);
    } finally {
      setLoading(false);
    }
  }, [stageFilter, fitFilter, channelFilter, missingFollowUp, sourceFilter, countryFilter, sortBy, showAlert]);

  useEffect(() => {
    setLoading(true);
    loadJobs();
  }, [loadJobs]);

  // Deleted applications stay recoverable here until their undo is used
  const loadRecentDeletes = useCallback(async () => {
    try {
      const { deleted } = await api.getRecentDeletes(10);
      setRecentDeletes(deleted ?? []);
    } catch {
      setRecentDeletes([]);
    }
  }, []);

  useEffect(() => {
    loadRecentDeletes();
  }, [loadRecentDeletes]);

  // Drop selection when the visible list changes (filters / reload)
  useEffect(() => {
    setSelected(new Set());
  }, [jobs]);

  // Reset to first page when filters or sort change
  useEffect(() => {
    setPage(1);
  }, [stageFilter, fitFilter, channelFilter, missingFollowUp, sourceFilter, countryFilter, sortBy, pageSize]);

  const [countryOptions, setCountryOptions] = useState([{ value: '', label: 'All countries' }]);

  // Load distinct country codes once for the filter dropdown
  useEffect(() => {
    let cancelled = false;

    async function loadCountries() {
      try {
        const { jobs: allJobs } = await api.getJobs();
        if (cancelled) return;

        const codes = [...new Set(allJobs.map((job) => job.countryCode).filter(Boolean))].sort();
        setCountryOptions([
          { value: '', label: 'All countries' },
          ...codes.map((code) => ({ value: code, label: code })),
        ]);
      } catch {
        // Keep default option when the jobs list cannot be loaded.
      }
    }

    loadCountries();
    return () => {
      cancelled = true;
    };
  }, []);

  const sortedJobs = useMemo(() => sortJobs(jobs, sortBy), [jobs, sortBy]);
  const totalPages = Math.max(1, Math.ceil(sortedJobs.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageJobs = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedJobs.slice(start, start + pageSize);
  }, [sortedJobs, currentPage, pageSize]);

  const pageSelectedCount = pageJobs.filter((job) => selected.has(job.id)).length;
  const allPageSelected = pageJobs.length > 0 && pageSelectedCount === pageJobs.length;
  const someSelected = selected.size > 0;

  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allPageSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const job of pageJobs) next.delete(job.id);
        return next;
      });
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      for (const job of pageJobs) next.add(job.id);
      return next;
    });
  }

  async function handleBulk(action) {
    const ids = [...selected];
    if (ids.length === 0 || bulkBusy) return;

    if (
      action === 'remove' &&
      !window.confirm(
        `Delete ${ids.length} job(s)? Each delete is recorded in history; undo from the Recently deleted list.`,
      )
    ) {
      return;
    }

    setBulkBusy(true);
    setAlert(null);

    let ok = 0;
    let fail = 0;
    const proposalIds = [];
    let proposalDate = null;

    for (const id of ids) {
      try {
        const result = await applyBulkAction(id, action);
        ok += 1;
        if (action === 'applied' && result?.proposedFollowUpDate) {
          proposalIds.push(id);
          proposalDate = proposalDate ?? result.proposedFollowUpDate;
        }
      } catch {
        fail += 1;
      }
    }

    await loadJobs();
    if (action === 'remove') await loadRecentDeletes();
    setBulkBusy(false);

    // Surface the server's today+7 proposal so the quick path matches the form
    if (proposalIds.length > 0) {
      setFollowUpProposal({ date: proposalDate, ids: proposalIds });
    }

    if (fail === 0) {
      const labels = {
        remove: `Removed ${ok} job(s).`,
        rejected: `Marked ${ok} job(s) as rejected.`,
        applied: `Marked ${ok} job(s) as applied.`,
        neutral: `Reset ${ok} job(s) to neutral.`,
        cv: `CV generation started for ${ok} job(s).`,
      };
      showAlert(labels[action] ?? `Updated ${ok} job(s).`, 'info');
    } else {
      showAlert(`${ok} succeeded, ${fail} failed.`);
    }
  }

  // Restore one deleted application through its delete history row
  async function handleUndoDelete(entry) {
    setUndoingDeleteId(entry.changeId);
    setAlert(null);
    setUndoConflict(null);

    try {
      const result = await api.undoChange(entry.jobId, entry.changeId);
      await loadJobs();
      await loadRecentDeletes();
      if (result.job) {
        showAlert(`Restored ${deletedLabel(entry)}.`, 'info');
      } else {
        showAlert('Undo recorded.', 'info');
      }
    } catch (err) {
      if (err.code === 'UNDO_CONFLICT') {
        // 409 body: the newer change that blocks this undo (FR-016)
        setUndoConflict(err.newerChange ?? null);
        showAlert(`${err.message} Newer change: ${describeChange(err.newerChange)}`);
      } else {
        showAlert(err.message);
      }
      await loadRecentDeletes();
    } finally {
      setUndoingDeleteId(null);
    }
  }

  // Save the (editable) proposed follow-up for every job marked applied
  async function handleSaveFollowUpProposal() {
    if (!followUpProposal?.date) return;
    setSavingFollowUp(true);
    setAlert(null);

    let ok = 0;
    let fail = 0;
    for (const id of followUpProposal.ids) {
      try {
        await api.updateJob(id, { followUpDate: followUpProposal.date });
        ok += 1;
      } catch {
        fail += 1;
      }
    }

    await loadJobs();
    setSavingFollowUp(false);
    const { date } = followUpProposal;
    setFollowUpProposal(null);
    showAlert(
      fail === 0
        ? `Follow-up date ${date} saved for ${ok} job(s).`
        : `${ok} follow-up date(s) saved, ${fail} failed.`,
      fail === 0 ? 'info' : 'err',
    );
  }

  return (
    <div>
      <h1>Jobs</h1>
      <p className="subtitle">Browse collected job listings.</p>

      <div className="filter-bar">
        <div className="filter-field">
          <label htmlFor="filter-stage">Stage</label>
          <select
            id="filter-stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
          >
            {STAGE_OPTIONS.map(({ value, label }) => (
              <option key={value || 'all-stages'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor="filter-fit">Fit</label>
          <select
            id="filter-fit"
            value={fitFilter}
            onChange={(e) => setFitFilter(e.target.value)}
          >
            {FIT_OPTIONS.map(({ value, label }) => (
              <option key={value || 'all-fits'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor="filter-channel">Channel</label>
          <select
            id="filter-channel"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
          >
            {CHANNEL_OPTIONS.map(({ value, label }) => (
              <option key={value || 'all-channels'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <label className="filter-check">
          <input
            type="checkbox"
            checked={missingFollowUp}
            onChange={(e) => setMissingFollowUp(e.target.checked)}
          />
          <span>Missing follow-up</span>
        </label>

        <div className="filter-field">
          <label htmlFor="filter-source">Source</label>
          <select
            id="filter-source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            {SOURCE_OPTIONS.map(({ value, label }) => (
              <option key={value || 'all'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor="filter-country">Country</label>
          <select
            id="filter-country"
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
          >
            {countryOptions.map(({ value, label }) => (
              <option key={value || 'all'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor="filter-sort">Sort by</label>
          <select
            id="filter-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            {SORT_OPTIONS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="loading-wrap">
          <div className="spinner" />
          <span className="loading-text">Loading jobs…</span>
        </div>
      ) : sortedJobs.length === 0 ? (
        <div className="empty-state-card">
          <p>No jobs match the current filters.</p>
          <p className="hint">Paste a listing on the Dashboard to get started.</p>
        </div>
      ) : (
        <>
          <div className="bulk-bar">
            <label className="bulk-select-all">
              <input
                type="checkbox"
                checked={allPageSelected}
                onChange={toggleSelectAll}
                disabled={bulkBusy}
              />
              <span>
                {someSelected
                  ? `${selected.size} selected`
                  : `Select page (${pageJobs.length})`}
              </span>
            </label>

            {someSelected && (
              <div className="bulk-actions">
                {BULK_ACTIONS.map(({ id, label, danger }) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn${danger ? ' btn-danger' : ''}`}
                    onClick={() => handleBulk(id)}
                    disabled={bulkBusy}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="job-list">
            {pageJobs.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                selected={selected.has(job.id)}
                onToggleSelect={toggleSelect}
                selectDisabled={bulkBusy}
              />
            ))}
          </div>

          <div className="pagination">
            <p className="list-count">
              {sortedJobs.length} job(s) · page {currentPage} of {totalPages}
            </p>
            <div className="pagination-controls">
              <label className="pagination-size">
                Per page
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  disabled={bulkBusy}
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn"
                onClick={() => setPage(currentPage - 1)}
                disabled={bulkBusy || currentPage <= 1}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setPage(currentPage + 1)}
                disabled={bulkBusy || currentPage >= totalPages}
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}

      {followUpProposal && (
        <div className="follow-up-proposal">
          <span className="follow-up-proposal-label">
            Proposed follow-up for {followUpProposal.ids.length} job(s)
          </span>
          <input
            type="date"
            aria-label="Proposed follow-up date"
            value={followUpProposal.date ?? ''}
            onChange={(e) =>
              setFollowUpProposal((prev) => ({ ...prev, date: e.target.value }))
            }
            disabled={savingFollowUp}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSaveFollowUpProposal}
            disabled={savingFollowUp || !followUpProposal.date}
          >
            {savingFollowUp ? 'Saving…' : 'Save follow-up'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setFollowUpProposal(null)}
            disabled={savingFollowUp}
          >
            Skip
          </button>
        </div>
      )}

      {undoConflict && (
        <section className="card job-detail-section">
          <div className="card-title">Undo refused</div>
          <div className="alert alert-err">
            <div>Newer change: {describeChange(undoConflict)}</div>
            <button type="button" className="btn" onClick={() => setUndoConflict(null)}>
              Dismiss
            </button>
          </div>
        </section>
      )}

      {recentDeletes.length > 0 && (
        <section className="card job-detail-section">
          <div className="card-title">Recently deleted</div>
          <p className="hint">Deleted applications stay here until their delete is undone.</p>
          <ul className="history-list">
            {recentDeletes.map((entry) => (
              <li key={entry.changeId} className="history-row">
                <div className="history-meta">
                  <strong>{deletedLabel(entry)}</strong>
                  {entry.applicationStage ? ` · ${entry.applicationStage}` : ''}
                  {' · deleted '}
                  {entry.deletedAt}
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleUndoDelete(entry)}
                  disabled={undoingDeleteId === entry.changeId || bulkBusy}
                >
                  {undoingDeleteId === entry.changeId ? 'Undoing…' : 'Undo delete'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {alert && (
        <div className={`alert alert-${alert.type === 'info' ? 'info' : 'err'}`}>
          {alert.message}
        </div>
      )}
    </div>
  );
}
