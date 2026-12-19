import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { checkRateLimit } from '../utils/rateLimit';

const MAX_EXPLANATION_LEN = 1000;

interface SubmitAppealData {
  strikeId: string;
  explanation: string;
}

export const submitAppeal = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in.');
  }

  const { uid, token } = request.auth;
  if (!token.email_verified) {
    throw new HttpsError('permission-denied', 'University email must be verified to submit an appeal.');
  }

  const { strikeId, explanation } = (request.data || {}) as SubmitAppealData;
  const trimmed = typeof explanation === 'string' ? explanation.trim() : '';

  if (typeof strikeId !== 'string' || !strikeId.trim() || !trimmed) {
    throw new HttpsError('invalid-argument', 'Missing strikeId or explanation.');
  }
  if (trimmed.length > MAX_EXPLANATION_LEN) {
    throw new HttpsError('invalid-argument', `Explanation must be ${MAX_EXPLANATION_LEN} characters or fewer.`);
  }

  await checkRateLimit(uid, 'appeal', 5);

  const db = admin.firestore();
  const strikeSnap = await db.collection('users').doc(uid).collection('strikes').doc(strikeId).get();
  if (!strikeSnap.exists) {
    throw new HttpsError('not-found', 'Referenced strike was not found for this account.');
  }

  const existingPending = await db
    .collection('appeals')
    .where('uid', '==', uid)
    .where('strikeId', '==', strikeId)
    .where('status', '==', 'pending')
    .limit(1)
    .get();
  if (!existingPending.empty) {
    throw new HttpsError('already-exists', 'A pending appeal already exists for this strike.');
  }

  const appealRef = db.collection('appeals').doc();
  await appealRef.set({
    id: appealRef.id,
    uid,
    strikeId,
    explanation: trimmed,
    status: 'pending',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { success: true, appealId: appealRef.id };
});
