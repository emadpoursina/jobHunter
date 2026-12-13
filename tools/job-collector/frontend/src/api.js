const BASE = '/api';

// Build the Error thrown for a non-2xx response.
//
// Callers need more than `error`/`code`: an undo refusal (409 UNDO_CONFLICT)
// carries the newer change that blocks it, and a failed import confirm (500)
// carries `rolledBack` plus `cleanupErrors`. The whole JSON body is spread onto
// the error and kept on `err.body`, so no structured field is dropped.
export function apiError(data, statusText) {
  const body = data && typeof data === 'object' ? data : {};
  const err = new Error(body.error || statusText || 'Request failed');
  Object.assign(err, body, { code: body.code || 'INTERNAL_ERROR' });
  err.body = body;
  return err;
}

// Shared fetch wrapper for all API calls
async function request(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(data, res.statusText);
  return data;
}

// Build query string for job list filters
function jobsQuery(filters = {}) {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.source) params.set('source', filters.source);
  if (filters.country_code) params.set('country_code', filters.country_code);
  if (filters.application_stage) params.set('application_stage', filters.application_stage);
  if (filters.fit) params.set('fit', filters.fit);
  if (filters.channel) params.set('channel', filters.channel);
  if (filters.missing_follow_up) params.set('missing_follow_up', '1');
  if (filters.sort) params.set('sort', filters.sort);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const api = {
  // Jobs
  getJobs: (filters) => request('GET', `/jobs${jobsQuery(filters)}`),
  getJob: (id) => request('GET', `/jobs/${id}`),
  updateJob: (id, fields) => request('PATCH', `/jobs/${id}`, fields),
  deleteJob: (id, reason) => request('DELETE', `/jobs/${id}`, reason ? { reason } : undefined),
  getJobDocuments: (id) => request('GET', `/jobs/${id}/documents`),
  documentFileUrl: (id, relPath) =>
    `${BASE}/jobs/${id}/documents/file?path=${encodeURIComponent(relPath)}`,
  getJobHistory: (id) => request('GET', `/jobs/${id}/history`),
  getRecentDeletes: (limit = 10) => request('GET', `/jobs/deleted?limit=${limit}`),
  undoChange: (id, changeId) =>
    request('POST', `/jobs/${id}/history/${changeId}/undo`),

  // Collection
  getCollectors: () => request('GET', '/collectors'),
  collect: (source, config) => request('POST', '/collect', { source, config }),
  importCollect: (source, offers) => request('POST', '/collect/import', { source, offers }),
  getBrowserScripts: () => request('GET', '/browser-scripts'),
  getRuns: (limit = 20) => request('GET', `/runs?limit=${limit}`),
  getRun: (id) => request('GET', `/runs/${id}`),

  // Pipeline
  parseOffer: (text) => request('POST', '/parse', { text }),
  saveJob: (id, payload) => request('POST', `/jobs/${id}/save`, payload),
  generateCv: (id) => request('POST', `/jobs/${id}/cv`),
  getCvMarkdown: (id) => request('GET', `/jobs/${id}/cv`),
  downloadCvPdf: async (id) => {
    const res = await fetch(`${BASE}/jobs/${id}/cv/pdf`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw apiError(data, res.statusText || 'PDF conversion failed');
    }
    return res.blob();
  },
  generateCoverLetter: (id) => request('POST', `/jobs/${id}/cover-letter`),
  getCoverLetterMarkdown: (id) => request('GET', `/jobs/${id}/cover-letter`),
  downloadCoverLetterPdf: async (id) => {
    const res = await fetch(`${BASE}/jobs/${id}/cover-letter/pdf`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw apiError(data, res.statusText || 'PDF conversion failed');
    }
    return res.blob();
  },

  // Apply
  generateApplyScript: async (id) => {
    const data = await request('POST', '/apply/script', { jobId: id });
    return {
      ...data,
      grounded: data.grounded === true,
      fetchStatus: data.fetchStatus ?? 'unknown',
    };
  },
  markApplied: (id, appliedUrl, followUpDate) =>
    request('POST', `/jobs/${id}/applied`, {
      appliedUrl,
      ...(followUpDate ? { followUpDate } : {}),
    }),

  // Profile
  getProfile: () => request('GET', '/profile'),
  saveProfile: (markdown, baseRevision) =>
    request('PUT', '/profile', { markdown, baseRevision }),
  previewProfileUpdate: (prompt, baseRevision) =>
    request('POST', '/profile/ai-preview', { prompt, baseRevision }),
  applyProfileUpdate: (proposal, baseRevision) =>
    request('POST', '/profile/ai-apply', { proposal, baseRevision }),

  // Import preview
  previewImport: (applicationsDir) =>
    request('POST', '/import/preview', applicationsDir ? { applicationsDir } : {}),
  updateImportPreview: (previewId, rows) =>
    request('PATCH', `/import/preview/${previewId}`, { rows }),
  confirmImportPreview: (previewId) =>
    request('POST', `/import/preview/${previewId}/confirm`),
  cancelImportPreview: (previewId) =>
    request('POST', `/import/preview/${previewId}/cancel`),

  // Settings
  getSettings: () => request('GET', '/settings'),
  saveSettings: (settings) => request('PUT', '/settings', { settings }),
  testLlm: () => request('POST', '/settings/test'),
};
