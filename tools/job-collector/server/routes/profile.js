import { Router } from 'express';
import { previewProfileUpdate } from '../../pipeline/profileEditor.js';
import { getProfileDocument } from '../../pipeline/profile.js';
import { asyncHandler } from '../errors.js';

const router = Router();

// Return current master profile Markdown and revision fingerprint
router.get('/', asyncHandler(async (_req, res) => {
  const doc = await getProfileDocument();
  res.json(doc);
}));

// Save master profile Markdown after validation (optional baseRevision for optimistic lock).
// Phase 3: the profile file is Hermes-owned and read-only from this tracker.
router.put('/', (_req, res) => {
  res.status(403).json({
    error: 'The master profile is read-only in this tracker. Update it through Hermes.',
    code: 'PROFILE_READ_ONLY',
  });
});

// AI preview — returns proposal without writing the profile file
router.post('/ai-preview', asyncHandler(async (req, res) => {
  const { prompt, baseRevision } = req.body ?? {};
  const result = await previewProfileUpdate({ prompt, baseRevision });
  res.json(result);
}));

// AI apply — disabled: this app must not write the Hermes-owned profile.
router.post('/ai-apply', (_req, res) => {
  res.status(403).json({
    error: 'The master profile is read-only in this tracker. Update it through Hermes.',
    code: 'PROFILE_READ_ONLY',
  });
});

export default router;
