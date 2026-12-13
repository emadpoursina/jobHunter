import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { CLOSE_REASON_LABELS } from '../components/JobCard.jsx';
import { describeConfirmFailure } from '../importConfirmError.js';

const STAGE_OPTIONS = [
  'not_started',
  'draft',
  'reviewed',
  'sent',
  'screening',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
  'closed',
];

const EXPECTED = { sent: 31, closed: 8, draft: 1 };

function rowKey(row) {
  return row.sourceFolder ?? `target:${row.targetFolder}`;
}

export default function ImportPreview() {
  const navigate = useNavigate();
  const [previewId, setPreviewId] = useState(null);
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({ sent: 0, closed: 0, draft: 0, other: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState(null);
  const [applicationsDir, setApplicationsDir] = useState('');
  const [result, setResult] = useState(null);

  const showAlert = useCallback((message, type = 'err') => {
    setAlert({ message, type });
  }, []);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setResult(null);
    setAlert(null);
    try {
      const data = await api.previewImport(applicationsDir.trim() || null);
      setPreviewId(data.previewId);
      setRows(data.rows ?? []);
      setCounts(data.counts ?? {});
    } catch (err) {
      showAlert(err.message);
    } finally {
      setLoading(false);
    }
  }, [applicationsDir, showAlert]);

  useEffect(() => {
    loadPreview();
    // Load once with the environment default; the manual path field reloads explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const repostOptions = useMemo(
    () => rows.map((row) => row.targetFolder).filter(Boolean).sort(),
    [rows],
  );

  function updateRow(index, field, value) {
    setRows((prev) =>
      prev.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    );
    setCounts((prev) => {
      const next = { ...prev };
      if (field === 'applicationStage') {
        const oldStage = rows[index]?.applicationStage;
        const bucket = (stage) =>
          stage === 'sent' ? 'sent' : stage === 'closed' ? 'closed' : stage === 'draft' ? 'draft' : 'other';
        if (next[bucket(oldStage)] != null) next[bucket(oldStage)] -= 1;
        next[bucket(value)] = (next[bucket(value)] ?? 0) + 1;
      }
      return next;
    });
  }

  async function handleConfirm() {
    if (!previewId) return;
    setBusy(true);
    setAlert(null);
    try {
      await api.updateImportPreview(previewId, rows);
      const confirmed = await api.confirmImportPreview(previewId);
      setResult(confirmed);
      setPreviewId(null);
      showAlert(
        `Imported ${confirmed.created} application(s), copied ${confirmed.foldersCopied} folder(s).`,
        'info',
      );
    } catch (err) {
      // A 500 with `rolledBack: false` means the pre-confirm state could not be
      // restored: name what survived instead of a generic failure (FR-013).
      const failure = describeConfirmFailure(err);
      showAlert(failure.message, failure.type);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!previewId) {
      navigate('/jobs');
      return;
    }
    setBusy(true);
    try {
      await api.cancelImportPreview(previewId);
      showAlert('Preview cancelled. Nothing was written.', 'info');
      setPreviewId(null);
    } catch (err) {
      showAlert(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1>Import preview</h1>
      <p className="subtitle">
        Review the proposed applications before writing anything. Cancel leaves the tracker unchanged.
      </p>

      <div className="card import-preview-card">
        <div className="filter-bar">
          <div className="filter-field import-dir-field">
            <label htmlFor="import-dir">General applications directory</label>
            <input
              id="import-dir"
              type="text"
              value={applicationsDir}
              placeholder="Uses JOBHUNTER_GENERAL_APPLICATIONS_DIR"
              onChange={(e) => setApplicationsDir(e.target.value)}
              disabled={busy}
            />
          </div>
          <button type="button" className="btn" onClick={loadPreview} disabled={busy || loading}>
            Reload preview
          </button>
        </div>

        {loading ? (
          <div className="loading-wrap">
            <div className="spinner" />
            <span className="loading-text">Building preview…</span>
          </div>
        ) : (
          <>
            <p className="import-counts">
              Proposed: {rows.length} · sent {counts.sent ?? 0} · closed {counts.closed ?? 0} ·
              draft {counts.draft ?? 0} · other {counts.other ?? 0}
              {counts.sent === EXPECTED.sent &&
                counts.closed === EXPECTED.closed &&
                counts.draft === EXPECTED.draft && ' · matches the unedited Appendix C counts'}
            </p>

            <div className="import-table-wrap">
              <table className="import-table">
                <thead>
                  <tr>
                    <th>Source folder</th>
                    <th>Target folder</th>
                    <th>Title</th>
                    <th>Company</th>
                    <th>Stage</th>
                    <th>Close reason</th>
                    <th>Sent date</th>
                    <th>Approx.</th>
                    <th>Repost of</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={rowKey(row)}>
                      <td>{row.sourceFolder ?? '—'}</td>
                      <td>
                        <input
                          type="text"
                          value={row.targetFolder ?? ''}
                          onChange={(e) => updateRow(index, 'targetFolder', e.target.value)}
                          disabled={busy}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          dir="auto"
                          value={row.title ?? ''}
                          onChange={(e) => updateRow(index, 'title', e.target.value)}
                          disabled={busy}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          dir="auto"
                          value={row.company ?? ''}
                          onChange={(e) => updateRow(index, 'company', e.target.value)}
                          disabled={busy}
                        />
                      </td>
                      <td>
                        <select
                          value={row.applicationStage}
                          onChange={(e) => updateRow(index, 'applicationStage', e.target.value)}
                          disabled={busy}
                        >
                          {STAGE_OPTIONS.map((stage) => (
                            <option key={stage} value={stage}>{stage}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          value={row.closeReason ?? ''}
                          onChange={(e) => updateRow(index, 'closeReason', e.target.value || null)}
                          disabled={busy || row.applicationStage !== 'closed'}
                        >
                          <option value="">—</option>
                          {Object.entries(CLOSE_REASON_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="date"
                          value={row.sentDate ?? ''}
                          onChange={(e) => updateRow(index, 'sentDate', e.target.value || null)}
                          disabled={busy}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(row.sentDateApproximate)}
                          onChange={(e) =>
                            updateRow(index, 'sentDateApproximate', e.target.checked)
                          }
                          disabled={busy}
                        />
                      </td>
                      <td>
                        <select
                          value={row.repostOfFolder ?? ''}
                          onChange={(e) => updateRow(index, 'repostOfFolder', e.target.value || null)}
                          disabled={busy}
                        >
                          <option value="">—</option>
                          {repostOptions.map((folder) => (
                            <option key={folder} value={folder}>{folder}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        {row.alreadyImported && <span className="import-flag">Already imported</span>}
                        {row.unmatchedAfterConfirm && (
                          <span className="import-flag">Not auto-imported</span>
                        )}
                        {row.notes && <span className="import-note">{row.notes}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="btn-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleConfirm}
                disabled={busy || !previewId}
              >
                {busy ? 'Working…' : 'Confirm import'}
              </button>
              <button type="button" className="btn" onClick={handleCancel} disabled={busy}>
                Cancel
              </button>
            </div>
          </>
        )}

        {result && (
          <p className="hint">
            Created {result.created}, skipped {result.skipped}, folders copied {result.foldersCopied}.
          </p>
        )}

        {alert && (
          <div className={`alert alert-${alert.type ?? 'err'}`}>{alert.message}</div>
        )}
      </div>
    </div>
  );
}
