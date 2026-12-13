import { useEffect, useState } from 'react';
import { api } from '../api.js';
import CvPreview from '../components/CvPreview.jsx';

function downloadMarkdown(markdown, filename) {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

// Phase 3: the master profile is Hermes-owned. This page reads and previews it
// only — there is no Save control and no AI apply.
export default function ProfileEditor({ onDirtyChange }) {
  const [loading, setLoading] = useState(true);
  const [markdown, setMarkdown] = useState('');
  const [alert, setAlert] = useState(null);

  useEffect(() => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      try {
        const doc = await api.getProfile();
        if (!cancelled) setMarkdown(doc.markdown ?? '');
      } catch (err) {
        if (!cancelled) setAlert(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div className="profile-editor-page">
        <h1>Profile</h1>
        <div className="loading-wrap">
          <div className="spinner" />
          <span className="loading-text">Loading profile…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="profile-editor-page">
      <div className="profile-editor-header">
        <div>
          <h1>Profile</h1>
          <p className="subtitle">
            Read-only — the master profile is owned by Hermes. Edit it there, not in this tracker.
          </p>
        </div>
        <div className="btn-actions profile-editor-actions">
          <button
            type="button"
            className="btn"
            onClick={() => downloadMarkdown(markdown, 'master-profile.md')}
            disabled={!markdown}
          >
            Download master profile
          </button>
        </div>
      </div>

      <div className="alert alert-info">
        This tracker may show the profile but never writes the Hermes-owned file.
      </div>

      <div className="card profile-editor-pane">
        <div className="card-title">Markdown</div>
        <pre className="profile-editor-readonly" aria-readonly="true">
          {markdown}
        </pre>
      </div>

      <div className="card profile-editor-pane">
        <div className="card-title">Preview</div>
        <div className="profile-preview-wrap">
          <CvPreview markdown={markdown} safe />
        </div>
      </div>

      {alert && <div className="alert alert-err">{alert}</div>}
    </div>
  );
}
