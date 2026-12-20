import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { processHotScoreDecay } from '../scheduled/recomputeActiveHotScores';
import { checkRateLimit } from '../utils/rateLimit';

export const recomputeHotScores = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Must be authenticated to trigger hot score recomputation.');
  }

  if (request.auth.token.isModerator !== true) {
    throw new HttpsError('permission-denied', 'Only moderators can trigger hot score recomputation.');
  }

  await checkRateLimit(request.auth.uid, 'recomputeHotScores', 6);

  try {
    const result = await processHotScoreDecay();
    return {
      success: true,
      updatedCount: result.updatedCount,
      scannedCount: result.scannedCount,
      timestamp: Date.now(),
    };
  } catch (err) {
    console.error('recomputeHotScores failed:', err);
    throw new HttpsError('internal', 'Failed to recompute hot scores.');
  }
});
