import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { describeChange } from '../changeSummary.js';
import CvPreview from '../components/CvPreview.jsx';
import {
  CHANNEL_LABELS,
  CLOSE_REASON_LABELS,
  FIT_LABELS,
  matchScoreClass,
} from '../components/JobCard.jsx';
import StatusBadge from '../components/StatusBadge.jsx';

const CV_POLL_MS = 2000;
const CV_POLL_TIMEOUT_MS = 120000;
// Extensions GET /jobs/:id/documents/file can serve (mirrors server/routes/jobs.js).
const OPENABLE_DOCUMENT_EXTENSIONS = ['.pdf', '.txt', '.md'];

// The server marks each entry openable; fall back to the extension list for
// responses from an older server so the list never offers a link that 400s.
function documentIsOpenable(file) {
  if (typeof file?.openable === 'boolean') return file.openable;
  const name = String(file?.relPath ?? file?.name ?? '').toLowerCase();
  return OPENABLE_DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension));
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

function jobUpdatedAt(job) {
  return job?.updatedAt ?? job?.updated_at ?? '';
}

// Copy text to the clipboard and show a brief confirmation
async function copyToClipboard(text, onSuccess) {
  await navigator.clipboard.writeText(text);
  onSuccess?.();
}

// Trigger a browser download of a PDF blob
function downloadPdf(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}


const TRACKER_OPTIONS = {
  stages: [
    ['not_started', 'Not started'],
    ['draft', 'Draft'],
    ['reviewed', 'Reviewed'],
    ['sent', 'Sent'],
    ['screening', 'Screening'],
    ['interview', 'Interview'],
    ['offer', 'Offer'],
    ['rejected', 'Rejected'],
    ['withdrawn', 'Withdrawn'],
    ['closed', 'Closed'],
  ],
  closeReasons: Object.entries(CLOSE_REASON_LABELS),
  fits: Object.entries(FIT_LABELS),
  channels: Object.entries(CHANNEL_LABELS),
};

// Local YYYY-MM-DD, optionally offset by days.
function dateInDays(days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Build editable tracker state from an API job.
function trackerFormFromJob(job) {
  return {
    applicationStage: job?.applicationStage ?? 'not_started',
    closeReason: job?.closeReason ?? '',
    fit: job?.fit ?? '',
    fitNote: job?.fitNote ?? '',
    channel: job?.channel ?? '',
    contact: job?.contact ?? '',
    nextAction: job?.nextAction ?? '',
    followUpDate: job?.followUpDate ?? '',
    deadline: job?.deadline ?? '',
    receivedDate: job?.receivedDate ?? '',
    sentDate: job?.sentDate ?? '',
    sentDateApproximate: Boolean(job?.sentDateApproximate),
    repostOfJobId: job?.repostOfJobId ? String(job.repostOfJobId) : '',
  };
}

function listingFormFromJob(job) {
  return {
    title: job?.title ?? '',
    company: job?.company ?? '',
    location: job?.location ?? '',
    salary: job?.salary ?? '',
    sourceUrl: job?.sourceUrl ?? job?.source_url ?? '',
  };
}

export default function JobDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [job, setJob] = useState(null);
  const [cvMarkdown, setCvMarkdown] = useState(null);
  const [generatingCv, setGeneratingCv] = useState(false);
  const [cvGenBaseline, setCvGenBaseline] = useState(null);
  const [coverLetterMarkdown, setCoverLetterMarkdown] = useState(null);
  const [generatingCoverLetter, setGeneratingCoverLetter] = useState(false);
  const [coverLetterGenBaseline, setCoverLetterGenBaseline] = useState(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [generatingApplyScript, setGeneratingApplyScript] = useState(false);
  const [markingApplied, setMarkingApplied] = useState(false);
  const [applyScript, setApplyScript] = useState(null);
  const [applyPdfPath, setApplyPdfPath] = useState(null);
  const [applyWarnings, setApplyWarnings] = useState([]);
  const [applyGrounded, setApplyGrounded] = useState(null);
  const [applyFetchStatus, setApplyFetchStatus] = useState(null);
  const [copiedScript, setCopiedScript] = useState(false);
  const [alert, setAlert] = useState(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [applyUrlInput, setApplyUrlInput] = useState('');
  const [savingApplyUrl, setSavingApplyUrl] = useState(false);
  const [convertingCvPdf, setConvertingCvPdf] = useState(false);
  const [convertingCoverLetterPdf, setConvertingCoverLetterPdf] = useState(false);
  const [trackerForm, setTrackerForm] = useState(() => trackerFormFromJob(null));
  const [savingTracker, setSavingTracker] = useState(false);
  const [listingForm, setListingForm] = useState(() => listingFormFromJob(null));
  const [savingListing, setSavingListing] = useState(false);
  const [documents, setDocuments] = useState([]);
  // Inline failure for a document that will not open (no raw JSON in a tab)
  const [documentError, setDocumentError] = useState(null);
  const [openingDocument, setOpeningDocument] = useState(null);
  const [historyRows, setHistoryRows] = useState([]);
  const [undoingId, setUndoingId] = useState(null);
  // The newer change that refused an undo, kept on screen after the alert fades
  const [undoConflict, setUndoConflict] = useState(null);
  const [followUpProposal, setFollowUpProposal] = useState(null);
  const [savingFollowUp, setSavingFollowUp] = useState(false);
  const [jobOptions, setJobOptions] = useState([]);

  // Show a dismissible alert for 5 seconds
  const showAlert = useCallback((message, type = 'err') => {
    setAlert({ message, type });
    const timer = setTimeout(() => setAlert(null), 5000);
    return () => clearTimeout(timer);
  }, []);

  // Load job record and CV markdown when available
  const loadJob = useCallback(async () => {
    const { job: data } = await api.getJob(id);
    setJob(data);

    const cvPath = data.cvMdPath ?? data.cv_md_path;
    let nextMarkdown = null;
    if (cvPath) {
      try {
        const { markdown } = await api.getCvMarkdown(id);
        nextMarkdown = markdown;
      } catch {
        nextMarkdown = null;
      }
    }
    setCvMarkdown(nextMarkdown);

    const coverLetterPath = data.coverLetterMdPath ?? data.cover_letter_md_path;
    let nextCoverLetter = null;
    if (coverLetterPath) {
      try {
        const { markdown } = await api.getCoverLetterMarkdown(id);
        nextCoverLetter = markdown;
      } catch {
        nextCoverLetter = null;
      }
    }
    setCoverLetterMarkdown(nextCoverLetter);

    return { job: data, markdown: nextMarkdown, coverLetterMarkdown: nextCoverLetter };
  }, [id]);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      setLoading(true);
      try {
        await loadJob();
      } catch (err) {
        if (!cancelled) showAlert(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, [loadJob, showAlert]);

  useEffect(() => {
    const url = job?.applyUrl ?? job?.apply_url ?? '';
    setApplyUrlInput(url || '');
  }, [job?.applyUrl, job?.apply_url]);

  // Sync editable tracker fields only when the job changes, not on poll refresh.
  useEffect(() => {
    if (!job) return;
    setTrackerForm(trackerFormFromJob(job));
    setListingForm(listingFormFromJob(job));
  }, [job?.id]);

  // Load folder documents and change history for this application.
  useEffect(() => {
    let cancelled = false;
    if (!id) return undefined;

    async function loadSideData() {
      try {
        const { files } = await api.getJobDocuments(id);
        if (!cancelled) setDocuments(files ?? []);
      } catch {
        if (!cancelled) setDocuments([]);
      }      try {
        const { changes } = await api.getJobHistory(id);
        if (!cancelled) setHistoryRows(changes ?? []);
      } catch {
        if (!cancelled) setHistoryRows([]);
      }
    }

    loadSideData();
    return () => {
      cancelled = true;
    };
  }, [id, job?.folder, job?.updatedAt]);

  // Repost-of choices come from the current application list.
  useEffect(() => {
    let cancelled = false;
    api
      .getJobs()
      .then(({ jobs }) => {
        if (!cancelled) setJobOptions(jobs ?? []);
      })
      .catch(() => {
        if (!cancelled) setJobOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [job?.id]);

  // Poll until CV markdown appears / changes after generation starts
  useEffect(() => {
    if (!generatingCv || !cvGenBaseline) return;

    const interval = setInterval(async () => {
      try {
        if (Date.now() - cvGenBaseline.startedAt > CV_POLL_TIMEOUT_MS) {
          setGeneratingCv(false);
          setCvGenBaseline(null);
          showAlert('CV generation timed out. Check server logs / LLM settings.');
          return;
        }

        const { job: data, markdown: nextMarkdown } = await loadJob();
        const updated = jobUpdatedAt(data) > cvGenBaseline.updatedAt;
        const changed =
          nextMarkdown != null &&
          nextMarkdown.trim() &&
          nextMarkdown !== cvGenBaseline.markdown;
        if (updated || changed) {
          setGeneratingCv(false);
          setCvGenBaseline(null);
          if (nextMarkdown?.trim()) {
            showAlert('CV generated successfully.', 'info');
          } else {
            showAlert('CV generation finished but the file is empty. Try another model.');
          }
        }
      } catch (err) {
        setGeneratingCv(false);
        setCvGenBaseline(null);
        showAlert(err.message);
      }
    }, CV_POLL_MS);

    return () => clearInterval(interval);
  }, [generatingCv, cvGenBaseline, loadJob, showAlert]);

  useEffect(() => {
    if (!generatingCoverLetter || !coverLetterGenBaseline) return;

    const interval = setInterval(async () => {
      try {
        if (Date.now() - coverLetterGenBaseline.startedAt > CV_POLL_TIMEOUT_MS) {
          setGeneratingCoverLetter(false);
          setCoverLetterGenBaseline(null);
          showAlert('Cover letter generation timed out. Check server logs / LLM settings.');
          return;
        }

        const { job: data, coverLetterMarkdown: nextMarkdown } = await loadJob();
        const updated = jobUpdatedAt(data) > coverLetterGenBaseline.updatedAt;
        const changed =
          nextMarkdown != null &&
          nextMarkdown.trim() &&
          nextMarkdown !== coverLetterGenBaseline.markdown;
        if (updated || changed) {
          setGeneratingCoverLetter(false);
          setCoverLetterGenBaseline(null);
          if (nextMarkdown?.trim()) {
            showAlert('Cover letter generated successfully.', 'info');
          } else {
            showAlert('Cover letter generation finished but the file is empty. Try another model.');
          }
        }
      } catch (err) {
        setGeneratingCoverLetter(false);
        setCoverLetterGenBaseline(null);
        showAlert(err.message);
      }
    }, CV_POLL_MS);

    return () => clearInterval(interval);
  }, [generatingCoverLetter, coverLetterGenBaseline, loadJob, showAlert]);

  // Enqueue CV generation on the server
  async function handleGenerateCv() {
    setGeneratingCv(true);
    setAlert(null);
    setCvGenBaseline({
      updatedAt: jobUpdatedAt(job),
      markdown: cvMarkdown,
      startedAt: Date.now(),
    });

    try {
      await api.generateCv(id);
    } catch (err) {
      setGeneratingCv(false);
      setCvGenBaseline(null);
      showAlert(err.message);
    }
  }

  async function handleGenerateCoverLetter() {
    setGeneratingCoverLetter(true);
    setAlert(null);
    setCoverLetterGenBaseline({
      updatedAt: jobUpdatedAt(job),
      markdown: coverLetterMarkdown,
      startedAt: Date.now(),
    });

    try {
      await api.generateCoverLetter(id);
    } catch (err) {
      setGeneratingCoverLetter(false);
      setCoverLetterGenBaseline(null);
      showAlert(err.message);
    }
  }

  // Convert the saved CV markdown to PDF and download it
  async function handleDownloadCvPdf() {
    if (!cvMarkdown) return;

    setConvertingCvPdf(true);
    setAlert(null);

    try {
      const blob = await api.downloadCvPdf(id);
      downloadPdf(blob, 'Emad-Poursina-Cv.pdf');
      showAlert('PDF downloaded.', 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setConvertingCvPdf(false);
    }
  }

  // Convert the saved cover letter markdown to PDF and download it
  async function handleDownloadCoverLetterPdf() {
    if (!coverLetterMarkdown) return;

    setConvertingCoverLetterPdf(true);
    setAlert(null);

    try {
      const blob = await api.downloadCoverLetterPdf(id);
      downloadPdf(blob, 'Emad-Poursina-Cover-Letter.pdf');
      showAlert('PDF downloaded.', 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setConvertingCoverLetterPdf(false);
    }
  }

  // Generate the company apply fill-assist userscript and show it on the page
  async function handleGenerateApplyScript() {
    setGeneratingApplyScript(true);
    setAlert(null);
    setApplyScript(null);
    setApplyPdfPath(null);
    setApplyWarnings([]);
    setApplyGrounded(null);
    setApplyFetchStatus(null);

    try {
      const data = await api.generateApplyScript(id);
      setApplyScript(data.script);
      setApplyPdfPath(data.pdfPath ?? null);
      setApplyWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      setApplyGrounded(data.grounded === true);
      setApplyFetchStatus(data.fetchStatus ?? 'unknown');
      showAlert(
        'Apply script ready. Open the company apply page, paste into DevTools, review fields, then submit yourself.',
        'info',
      );
    } catch (err) {
      showAlert(err.message);
    } finally {
      setGeneratingApplyScript(false);
    }
  }

  // Copy the generated apply script from the on-page box
  async function handleCopyApplyScript() {
    if (!applyScript) return;
    try {
      await copyToClipboard(applyScript, () => {
        setCopiedScript(true);
        setTimeout(() => setCopiedScript(false), 2000);
      });
    } catch (err) {
      showAlert(err.message || 'Failed to copy script');
    }
  }

  // Record applied_at + applied_url for the company application
  async function handleMarkApplied() {
    setMarkingApplied(true);
    setAlert(null);

    const appliedUrl = job?.applyUrl ?? job?.apply_url ?? job?.sourceUrl ?? null;

    try {
      const response = await api.markApplied(id, appliedUrl);
      const updated = response.job;
      setJob(updated);
      setTrackerForm(trackerFormFromJob(updated));
      await reloadHistory();

      // The route proposes today + 7 whenever the follow-up is still empty.
      if (response.proposedFollowUpDate && !updated?.followUpDate) {
        setFollowUpProposal(response.proposedFollowUpDate);
        showAlert(
          `Application recorded (applied_at timestamp saved). Proposed follow-up: ${response.proposedFollowUpDate}.`,
          'info',
        );
      } else {
        showAlert('Application recorded (applied_at timestamp saved).', 'info');
      }
    } catch (err) {
      showAlert(err.message);
    } finally {
      setMarkingApplied(false);
    }
  }

  // Accept or edit the proposed follow-up on this quick mark-applied path
  async function handleSaveFollowUpProposal() {
    if (!followUpProposal) return;
    setSavingFollowUp(true);
    setAlert(null);

    try {
      const { job: updated } = await api.updateJob(id, {
        followUpDate: followUpProposal,
      });
      setJob(updated);
      setTrackerForm(trackerFormFromJob(updated));
      await reloadHistory();
      setFollowUpProposal(null);
      showAlert(`Follow-up date saved: ${updated?.followUpDate}.`, 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setSavingFollowUp(false);
    }
  }

  const isDecisionStage =
    job?.applicationStage === 'sent' ||
    job?.applicationStage === 'rejected' ||
    job?.applicationStage === 'withdrawn' ||
    Boolean(job?.appliedAt);

  // Update collector status (neutral reset) or legacy status path
  async function handleStatusChange(status) {
    setUpdatingStatus(true);
    setAlert(null);

    try {
      const { job: updated } = await api.updateJob(id, { status });
      setJob(updated);
      const message = status === 'neutral' ? 'Collector status reset.' : `Marked as ${status}.`;
      showAlert(message, 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handleStageChange(applicationStage) {
    setUpdatingStatus(true);
    setAlert(null);

    try {
      const { job: updated } = await api.updateJob(id, { applicationStage });
      setJob(updated);
      showAlert(`Stage set to ${applicationStage}.`, 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setUpdatingStatus(false);
    }
  }

  // Copy the offer markdown file path to the clipboard
  async function handleCopyPath() {
    const path = job?.offerMdPath ?? job?.offer_md_path;
    if (!path) return;

    try {
      await copyToClipboard(path, () => {
        setCopiedPath(true);
        setTimeout(() => setCopiedPath(false), 2000);
      });
    } catch (err) {
      showAlert(err.message || 'Failed to copy path');
    }
  }

  // Edit the listing fields the importer derives from folder slugs.
  function handleListingChange(field, value) {
    setListingForm((prev) => ({ ...prev, [field]: value }));
  }

  // Open a folder document only when the server can serve it. The window is
  // opened up front so the click stays trusted, then pointed at the file; a
  // failure is reported inside Job detail instead of showing raw JSON in a tab.
  async function handleOpenDocument(file) {
    if (!documentIsOpenable(file)) return;
    setDocumentError(null);
    setOpeningDocument(file.relPath);

    const url = api.documentFileUrl(id, file.relPath);
    const opened = window.open('', '_blank');

    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (!res.ok) {
        let reason =
          res.status === 404
            ? 'the file is no longer in the application folder'
            : `the tracker answered ${res.status}`;
        // The error body is JSON; read its message instead of showing the body.
        try {
          const body = await fetch(url).then((r) => r.json());
          if (body?.error) reason = body.error;
        } catch {
          // keep the status-based message
        }
        opened?.close();
        setDocumentError(`${file.relPath}: ${reason}`);
        return;
      }
      if (opened) opened.location.replace(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      opened?.close();
      setDocumentError(`${file.relPath}: ${err.message || 'could not be opened'}`);
    } finally {
      setOpeningDocument(null);
    }
  }

  async function handleSaveListing(event) {
    event.preventDefault();
    setSavingListing(true);
    setAlert(null);

    try {
      const { job: updated } = await api.updateJob(id, {
        title: listingForm.title,
        company: listingForm.company,
        location: listingForm.location,
        salary: listingForm.salary,
        sourceUrl: listingForm.sourceUrl,
      });
      setJob(updated);
      showAlert('Listing fields saved.', 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setSavingListing(false);
    }
  }

  async function handleSaveApplyUrl() {
    setSavingApplyUrl(true);
    setAlert(null);

    try {
      const { job: updated } = await api.updateJob(id, { applyUrl: applyUrlInput });
      setJob(updated);
      showAlert('Company apply URL saved.', 'info');
    } catch (err) {
      showAlert(err.message);
    } finally {
      setSavingApplyUrl(false);
    }
  }

  // Remove the job record and return to the list
  async function handleDelete() {
    if (
      !window.confirm(
        'Delete this job? The delete is recorded in history; undo it from the Recently deleted list on the Jobs page.',
      )
    ) {
      return;
    }

    try {
      await api.deleteJob(id);
      navigate('/jobs');
    } catch (err) {
      showAlert(err.message);
    }
  }

  // Edit one tracker field; moving to sent proposes today + 7 days (editable).
  function handleTrackerChange(field, value) {
    setTrackerForm((prev) => ({ ...prev, [field]: value }));
  }

  async function reloadHistory() {
    try {
      const { changes } = await api.getJobHistory(id);
      setHistoryRows(changes ?? []);
    } catch {
      // Keep the previous history list when the refresh fails.
    }
  }

  // Save all editable Appendix A fields through the shared validator.
  async function handleSaveTracker(event) {
    event.preventDefault();
    if (trackerForm.applicationStage === 'closed' && !trackerForm.closeReason) {
      showAlert('Close reason is required when the stage is closed.');
      return;
    }

    setSavingTracker(true);
    setAlert(null);

    try {
      const payload = {
        applicationStage: trackerForm.applicationStage,
        closeReason: trackerForm.closeReason || null,
        fit: trackerForm.fit || null,
        fitNote: trackerForm.fitNote,
        channel: trackerForm.channel || null,
        contact: trackerForm.contact,
        nextAction: trackerForm.nextAction,
        followUpDate: trackerForm.followUpDate,
        deadline: trackerForm.deadline,
        receivedDate: trackerForm.receivedDate,
        sentDate: trackerForm.sentDate,
        sentDateApproximate: trackerForm.sentDateApproximate,
        repostOfJobId: trackerForm.repostOfJobId ? Number(trackerForm.repostOfJobId) : null,
      };

      const response = await api.updateJob(id, payload);
      const updated = response.job;
      setJob(updated);
      setTrackerForm(trackerFormFromJob(updated));
      await reloadHistory();

      // Choosing stage `sent` here proposes today + 7 like the quick
      // mark-applied paths, so the primary stage→sent route is not silent.
      if (response.proposedFollowUpDate && !updated?.followUpDate) {
        setFollowUpProposal(response.proposedFollowUpDate);
        showAlert(
          `Application saved. Proposed follow-up: ${response.proposedFollowUpDate}.`,
          'info',
        );
      } else {
        showAlert('Application saved.', 'info');
      }
    } catch (err) {
      showAlert(err.message);
    } finally {
      setSavingTracker(false);
    }
  }

  async function handleUndo(changeId) {
    setUndoingId(changeId);
    setAlert(null);
    setUndoConflict(null);
    try {
      const result = await api.undoChange(id, changeId);
      if (result.job) {
        setJob(result.job);
        setTrackerForm(trackerFormFromJob(result.job));
      } else {
        navigate('/jobs');
        return;
      }
      await reloadHistory();
      showAlert('Change undone.', 'info');
    } catch (err) {
      if (err.code === 'UNDO_CONFLICT') {
        // 409 body: the newer change that blocks this undo (FR-016)
        setUndoConflict(err.newerChange ?? null);
        showAlert(`${err.message} Newer change: ${describeChange(err.newerChange)}`);
        await reloadHistory();
      } else {
        showAlert(err.message);
      }
    } finally {
      setUndoingId(null);
    }
  }

  if (loading) {
    return (
      <div>
        <h1>Job Detail</h1>
        <div className="loading-wrap">
          <div className="spinner" />
          <span className="loading-text">Loading job…</span>
        </div>
      </div>
    );
  }

  if (!job) {
    return (
      <div>
        <h1>Job Detail</h1>
        <div className="empty-state-card">
          <p>Job not found.</p>
          <Link to="/jobs" className="btn">
            Back to jobs
          </Link>
        </div>
      </div>
    );
  }

  const scoreClass = matchScoreClass(job.matchScore);
  const offerPath = job.offerMdPath ?? job.offer_md_path;
  const cvPath = job.cvMdPath ?? job.cv_md_path;
  const coverLetterPath = job.coverLetterMdPath ?? job.cover_letter_md_path;
  const requiredSkills = job.requiredSkills ?? job.required_skills ?? [];
  const niceToHave = job.niceToHave ?? job.nice_to_have ?? [];
  const responsibilities = job.responsibilities ?? [];
  const applyUrl = job.applyUrl ?? job.apply_url ?? null;
  const canGenerateApplyScript = Boolean(cvPath && applyUrl);

  return (
    <div className="job-detail">
      <div className="page-nav">
        <Link to="/jobs" className="back-link">
          ← Jobs
        </Link>
      </div>

      <header className="job-detail-header">
        <div className="job-detail-header-main">
          <h1>{job.title || 'Untitled role'}</h1>
          <p className="job-detail-meta">
            {[job.company, job.location].filter(Boolean).join(' · ') || 'Unknown company'}
          </p>
          <div className="job-detail-badges">
            <StatusBadge status={job.status} />
            <StatusBadge status={job.applicationStage} variant="stage" />
            <VisaBadge visa={job.visaSponsorship ?? job.visa_sponsorship} />
            <span className={`match-score ${scoreClass}`}>
              {job.matchScore != null ? `${job.matchScore}% match` : 'No score'}
            </span>
          </div>
        </div>

        <div className="job-detail-meta-row">
          <span className="job-detail-source">{job.source}</span>
          {job.countryCode && <span className="job-detail-country">{job.countryCode}</span>}
          {job.sourceUrl && (
            <a
              href={job.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="job-detail-link"
            >
              View listing
            </a>
          )}
        </div>
      </header>

      <section className="card job-detail-section">
        <div className="card-title">Listing</div>
        <form className="tracker-form" onSubmit={handleSaveListing}>
          <div className="tracker-grid">
            <div className="filter-field">
              <label htmlFor="listing-title">Title</label>
              <input
                id="listing-title"
                type="text"
                dir="auto"
                value={listingForm.title}
                onChange={(e) => handleListingChange('title', e.target.value)}
                disabled={savingListing}
              />
            </div>

            <div className="filter-field">
              <label htmlFor="listing-company">Company</label>
              <input
                id="listing-company"
                type="text"
                dir="auto"
                value={listingForm.company}
                onChange={(e) => handleListingChange('company', e.target.value)}
                disabled={savingListing}
              />
            </div>

            <div className="filter-field">
              <label htmlFor="listing-location">Location</label>
              <input
                id="listing-location"
                type="text"
                dir="auto"
                value={listingForm.location}
                onChange={(e) => handleListingChange('location', e.target.value)}
                disabled={savingListing}
              />
            </div>

            <div className="filter-field">
              <label htmlFor="listing-salary">Salary</label>
              <input
                id="listing-salary"
                type="text"
                dir="auto"
                value={listingForm.salary}
                onChange={(e) => handleListingChange('salary', e.target.value)}
                disabled={savingListing}
              />
            </div>
          </div>

          <div className="filter-field tracker-wide">
            <label htmlFor="listing-source-url">Listing link</label>
            <input
              id="listing-source-url"
              type="url"
              value={listingForm.sourceUrl}
              placeholder="https://…"
              onChange={(e) => handleListingChange('sourceUrl', e.target.value)}
              disabled={savingListing}
            />
            <p className="hint">Correct the title, company, location, salary, or listing link after import.</p>
          </div>

          <div className="btn-actions">
            <button type="submit" className="btn btn-primary" disabled={savingListing}>
              {savingListing ? 'Saving…' : 'Save listing fields'}
            </button>
          </div>
        </form>
      </section>

      <section className="card job-detail-section">
        <div className="card-title">Tracker</div>
        <form className="tracker-form" onSubmit={handleSaveTracker}>
          <div className="tracker-grid">
            <div className="filter-field">
              <label htmlFor="tracker-stage">Stage</label>
              <select
                id="tracker-stage"
                value={trackerForm.applicationStage}
                onChange={(e) => handleTrackerChange('applicationStage', e.target.value)}
                disabled={savingTracker}
              >
                {TRACKER_OPTIONS.stages.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-close-reason">Close reason</label>
              <select
                id="tracker-close-reason"
                value={trackerForm.closeReason}
                onChange={(e) => handleTrackerChange('closeReason', e.target.value)}
                disabled={savingTracker || trackerForm.applicationStage !== 'closed'}
              >
                <option value="">—</option>
                {TRACKER_OPTIONS.closeReasons.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
              {trackerForm.applicationStage === 'closed' && !trackerForm.closeReason && (
                <p className="field-error">Required when stage is closed.</p>
              )}
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-fit">Fit</label>
              <select
                id="tracker-fit"
                value={trackerForm.fit}
                onChange={(e) => handleTrackerChange('fit', e.target.value)}
                disabled={savingTracker}
              >
                <option value="">—</option>
                {TRACKER_OPTIONS.fits.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-channel">Channel</label>
              <select
                id="tracker-channel"
                value={trackerForm.channel}
                onChange={(e) => handleTrackerChange('channel', e.target.value)}
                disabled={savingTracker}
              >
                <option value="">—</option>
                {TRACKER_OPTIONS.channels.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-sent-date">Sent date</label>
              <input
                id="tracker-sent-date"
                type="date"
                value={trackerForm.sentDate || ''}
                onChange={(e) => handleTrackerChange('sentDate', e.target.value)}
                disabled={savingTracker}
              />
            </div>

            <label className="filter-check">
              <input
                type="checkbox"
                checked={trackerForm.sentDateApproximate}
                onChange={(e) => handleTrackerChange('sentDateApproximate', e.target.checked)}
                disabled={savingTracker}
              />
              <span>Sent date is approximate</span>
            </label>

            <div className="filter-field">
              <label htmlFor="tracker-follow-up">Follow-up date</label>
              <input
                id="tracker-follow-up"
                type="date"
                value={trackerForm.followUpDate || ''}
                onChange={(e) => handleTrackerChange('followUpDate', e.target.value)}
                disabled={savingTracker}
              />
              {trackerForm.applicationStage === 'sent' && !trackerForm.followUpDate && (
                <p className="hint">Proposed: {dateInDays(7)}</p>
              )}
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-deadline">Deadline</label>
              <input
                id="tracker-deadline"
                type="date"
                value={trackerForm.deadline || ''}
                onChange={(e) => handleTrackerChange('deadline', e.target.value)}
                disabled={savingTracker}
              />
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-received">Received date</label>
              <input
                id="tracker-received"
                type="date"
                value={trackerForm.receivedDate || ''}
                onChange={(e) => handleTrackerChange('receivedDate', e.target.value)}
                disabled={savingTracker}
              />
            </div>

            <div className="filter-field">
              <label htmlFor="tracker-repost">Repost of</label>
              <select
                id="tracker-repost"
                value={trackerForm.repostOfJobId}
                onChange={(e) => handleTrackerChange('repostOfJobId', e.target.value)}
                disabled={savingTracker}
              >
                <option value="">—</option>
                {jobOptions
                  .filter((option) => option.id !== job.id)
                  .map((option) => (
                    <option key={option.id} value={option.id}>
                      {[option.company, option.title].filter(Boolean).join(' · ') || `Job ${option.id}`}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="filter-field tracker-wide">
            <label htmlFor="tracker-fit-note">Fit note</label>
            <textarea
              id="tracker-fit-note"
              dir="auto"
              rows={2}
              value={trackerForm.fitNote || ''}
              onChange={(e) => handleTrackerChange('fitNote', e.target.value)}
              disabled={savingTracker}
            />
          </div>

          <div className="filter-field tracker-wide">
            <label htmlFor="tracker-next-action">Next action</label>
            <textarea
              id="tracker-next-action"
              dir="auto"
              rows={2}
              value={trackerForm.nextAction || ''}
              onChange={(e) => handleTrackerChange('nextAction', e.target.value)}
              disabled={savingTracker}
            />
          </div>

          <div className="filter-field tracker-wide">
            <label htmlFor="tracker-contact">Contact</label>
            <input
              id="tracker-contact"
              type="text"
              dir="auto"
              value={trackerForm.contact || ''}
              onChange={(e) => handleTrackerChange('contact', e.target.value)}
              disabled={savingTracker}
            />
            <p className="hint">Names, links, or addresses you type yourself. Mapping import never fills this.</p>
          </div>

          <div className="btn-actions">
            <button type="submit" className="btn btn-primary" disabled={savingTracker}>
              {savingTracker ? 'Saving…' : 'Save tracker fields'}
            </button>
          </div>
        </form>

        {followUpProposal && (
          <div className="follow-up-proposal">
            <span className="follow-up-proposal-label">Proposed follow-up date</span>
            <input
              type="date"
              aria-label="Proposed follow-up date"
              value={followUpProposal}
              onChange={(e) => setFollowUpProposal(e.target.value)}
              disabled={savingFollowUp}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveFollowUpProposal}
              disabled={savingFollowUp || !followUpProposal}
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
      </section>

      <section className="card job-detail-section">
        <div className="card-title">Documents</div>
        {!job.folder && <p className="hint">No folder is linked to this application.</p>}
        {job.folder && documents.length === 0 && (
          <p className="hint">No documents found in {job.folder}.</p>
        )}
        {documents.length > 0 && (
          <p className="hint">
            PDF, text and markdown files open in a new tab. Other files (CV source,
            generated HTML, archives) stay in the folder only.
          </p>
        )}
        {documentError && (
          <p className="document-error" role="alert">
            {documentError}{' '}
            <button
              type="button"
              className="btn document-error-dismiss"
              onClick={() => setDocumentError(null)}
            >
              Dismiss
            </button>
          </p>
        )}
        {documents.length > 0 && (
          <ul className="document-list">
            {documents.map((file) => (
              <li key={file.relPath}>
                {documentIsOpenable(file) ? (
                  <button
                    type="button"
                    className="document-open"
                    onClick={() => handleOpenDocument(file)}
                    disabled={openingDocument === file.relPath}
                  >
                    {openingDocument === file.relPath ? `Opening ${file.relPath}…` : file.relPath}
                  </button>
                ) : (
                  <span className="document-locked" title="This file type cannot be opened in the tracker">
                    {file.relPath}
                    <span className="document-locked-note"> — not openable here</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card job-detail-section">
        <div className="card-title">Company apply URL</div>
        <p className="detail-row">
          Careers / ATS form link (separate from the listing URL above).
        </p>
        {applyUrl && (
          <p className="detail-row">
            <a
              href={applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="job-detail-link"
            >
              Open company apply page
            </a>
          </p>
        )}
        <div className="apply-url-row">
          <input
            type="url"
            className="apply-url-input"
            placeholder="https://careers.example.com/apply/…"
            value={applyUrlInput}
            onChange={(e) => setApplyUrlInput(e.target.value)}
            disabled={savingApplyUrl}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSaveApplyUrl}
            disabled={savingApplyUrl}
          >
            {savingApplyUrl ? 'Saving…' : 'Save'}
          </button>
        </div>
      </section>

      {(requiredSkills.length > 0 || niceToHave.length > 0) && (
        <section className="card job-detail-section">
          <div className="card-title">Skills</div>

          {requiredSkills.length > 0 && (
            <div className="tag-group">
              <span className="tag-label">Required</span>
              {requiredSkills.map((skill) => (
                <span key={skill} className="tag tag-required">
                  {skill}
                </span>
              ))}
            </div>
          )}

          {niceToHave.length > 0 && (
            <div className="tag-group">
              <span className="tag-label">Nice to have</span>
              {niceToHave.map((skill) => (
                <span key={skill} className="tag tag-nice">
                  {skill}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {responsibilities.length > 0 && (
        <section className="card job-detail-section">
          <div className="card-title">Responsibilities</div>
          <ul className="responsibilities-list">
            {responsibilities.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {(job.employmentType || job.salary) && (
        <section className="card job-detail-section">
          <div className="card-title">Details</div>
          {job.employmentType && (
            <p className="detail-row">
              <strong>Employment:</strong> {job.employmentType}
            </p>
          )}
          {job.salary && (
            <p className="detail-row">
              <strong>Salary:</strong> {job.salary}
            </p>
          )}
        </section>
      )}

      {offerPath && (
        <section className="card job-detail-section">
          <div className="card-title">Offer Markdown</div>
          <div className="path-row">
            <code className="file-path">{offerPath}</code>
            <button type="button" className="btn" onClick={handleCopyPath}>
              {copiedPath ? 'Copied!' : 'Copy path'}
            </button>
          </div>
        </section>
      )}

      <section className="card job-detail-section">
        <div className="card-title">CV</div>

        {generatingCv && (
          <div className="loading-wrap">
            <div className="spinner" />
            <span className="loading-text">Generating CV…</span>
          </div>
        )}

        {!generatingCv && cvPath && cvMarkdown && (
          <>
            <CvPreview markdown={cvMarkdown} />
            <div className="btn-actions">
              <Link to={`/jobs/${id}/cv`} className="btn btn-primary">
                Open full CV
              </Link>
              <button
                type="button"
                className="btn"
                onClick={handleDownloadCvPdf}
                disabled={convertingCvPdf || generatingCv}
              >
                {convertingCvPdf ? 'Converting…' : 'Download PDF'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleGenerateCv}
                disabled={generatingCv}
              >
                Regenerate CV
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleGenerateApplyScript}
                disabled={generatingApplyScript || !canGenerateApplyScript}
                title={
                  !applyUrl
                    ? 'Set the company apply URL above first'
                    : !cvPath
                      ? 'Generate a CV first'
                      : 'Generate fill-assist script for the company apply page'
                }
              >
                {generatingApplyScript ? 'Generating…' : 'Generate apply script'}
              </button>
            </div>
            {!applyUrl && cvPath && (
              <p className="hint">Set the company apply URL above to generate a fill-assist script.</p>
            )}
          </>
        )}

        {!generatingCv && cvPath && !cvMarkdown && (
          <>
            <p className="hint">
              CV file is missing or empty (often a free/overloaded model returned nothing). Regenerate with a working model.
            </p>
            <div className="btn-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleGenerateCv}
                disabled={generatingCv}
              >
                Regenerate CV
              </button>
            </div>
          </>
        )}

        {!generatingCv && !cvPath && (
          <div className="btn-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleGenerateCv}
              disabled={generatingCv}
            >
              Generate CV
            </button>
          </div>
        )}
      </section>

      <section className="card job-detail-section">
        <div className="card-title">Cover letter</div>

        {generatingCoverLetter && (
          <div className="loading-wrap">
            <div className="spinner" />
            <span className="loading-text">Generating cover letter…</span>
          </div>
        )}

        {!generatingCoverLetter && coverLetterPath && coverLetterMarkdown && (
          <>
            <CvPreview markdown={coverLetterMarkdown} />
            <div className="btn-actions">
              <Link to={`/jobs/${id}/cover-letter`} className="btn btn-primary">
                Open full cover letter
              </Link>
              <button
                type="button"
                className="btn"
                onClick={handleDownloadCoverLetterPdf}
                disabled={convertingCoverLetterPdf || generatingCoverLetter}
              >
                {convertingCoverLetterPdf ? 'Converting…' : 'Download PDF'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleGenerateCoverLetter}
                disabled={generatingCoverLetter}
              >
                Regenerate cover letter
              </button>
            </div>
          </>
        )}

        {!generatingCoverLetter && coverLetterPath && !coverLetterMarkdown && (
          <>
            <p className="hint">
              Cover letter file is missing or empty. Regenerate with a working model.
            </p>
            <div className="btn-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleGenerateCoverLetter}
                disabled={generatingCoverLetter}
              >
                Regenerate cover letter
              </button>
            </div>
          </>
        )}

        {!generatingCoverLetter && !coverLetterPath && (
          <div className="btn-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleGenerateCoverLetter}
              disabled={generatingCoverLetter}
            >
              Generate cover letter
            </button>
            <Link to={`/jobs/${id}/cover-letter`} className="btn">
              Open viewer
            </Link>
          </div>
        )}
      </section>

      {(generatingApplyScript || applyScript) && (
        <section className="card job-detail-section">
          <div className="card-title">Apply Script</div>

          {generatingApplyScript && (
            <div className="loading-wrap">
              <div className="spinner" />
              <span className="loading-text">Generating apply script…</span>
            </div>
          )}

          {!generatingApplyScript && applyScript && (
            <>
              {applyPdfPath && (
                <p className="detail-row">
                  <strong>PDF:</strong> <code className="file-path">{applyPdfPath}</code>
                </p>
              )}
              <p className={`apply-grounding ${applyGrounded ? 'is-grounded' : 'is-fallback'}`}>
                <strong>HTML grounding:</strong>{' '}
                {applyGrounded ? 'Grounded in the fetched apply page' : 'Fallback selectors only'}
                {applyFetchStatus && ` (${applyFetchStatus})`}
              </p>
              {applyWarnings.length > 0 && (
                <ul className="apply-warnings">
                  {applyWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              <p className="hint">
                Copy the script below, open the{' '}
                {applyUrl ? (
                  <a href={applyUrl} target="_blank" rel="noopener noreferrer" className="job-detail-link">
                    company apply page
                  </a>
                ) : (
                  'company apply page'
                )}
                , paste into the DevTools console, review highlighted fields, and click Submit
                yourself.
              </p>
              <div className="browser-script-wrap">
                <div className="browser-script-header">
                  <span>Console script</span>
                  <button type="button" className="btn" onClick={handleCopyApplyScript}>
                    {copiedScript ? 'Copied!' : 'Copy script'}
                  </button>
                </div>
                <pre className="browser-script">{applyScript}</pre>
              </div>
            </>
          )}
        </section>
      )}

      <section className="card job-detail-section">
        <div className="card-title">History</div>
        {undoConflict && (
          <div className="alert alert-err">
            <div>
              Undo refused. Newer change: {describeChange(undoConflict)}
            </div>
            <button type="button" className="btn" onClick={() => setUndoConflict(null)}>
              Dismiss
            </button>
          </div>
        )}
        {historyRows.length === 0 && <p className="hint">No changes recorded yet.</p>}
        {historyRows.length > 0 && (
          <ul className="history-list">
            {historyRows.map((change) => (
              <li key={change.id} className="history-row">
                <div className="history-meta">
                  <strong>#{change.id}</strong> {change.action} · {change.actor} ·{' '}
                  {change.createdAt}
                  {change.reason ? ` · ${change.reason}` : ''}
                </div>
                <div className="history-values">
                  <span>old: {JSON.stringify(change.oldValues)}</span>
                  <span>new: {JSON.stringify(change.newValues)}</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleUndo(change.id)}
                  disabled={undoingId === change.id}
                >
                  {undoingId === change.id ? 'Undoing…' : 'Undo'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card job-detail-section">
        <div className="card-title">Application stage</div>
        <div className="btn-actions">
          <button
            type="button"
            className="btn"
            onClick={() => handleStatusChange('neutral')}
            disabled={updatingStatus}
            title="Reset collector/CV status only (raw/parsed/cv_generated)"
          >
            Reset collector status
          </button>
          <button
            type="button"
            className="btn"
            onClick={handleMarkApplied}
            disabled={markingApplied || job.applicationStage === 'sent'}
            title="Set stage to sent and record applied_at"
          >
            {job.applicationStage === 'sent' || job.appliedAt
              ? 'Marked applied (sent)'
              : 'Mark applied'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => handleStageChange('rejected')}
            disabled={updatingStatus || job.applicationStage === 'rejected'}
          >
            Mark rejected
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => handleStageChange('not_started')}
            disabled={updatingStatus || !isDecisionStage}
          >
            Reset stage
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={updatingStatus}
          >
            Delete job
          </button>
        </div>
        {job.appliedAt && (
          <p className="detail-row" style={{ marginTop: 12 }}>
            Applied at: {job.appliedAt}
            {job.appliedUrl ? (
              <>
                {' · '}
                <a href={job.appliedUrl} target="_blank" rel="noopener noreferrer">
                  applied URL
                </a>
              </>
            ) : null}
          </p>
        )}
      </section>

      {alert && (
        <div className={`alert alert-${alert.type === 'info' ? 'info' : 'err'}`}>
          {alert.message}
        </div>
      )}
    </div>
  );
}
