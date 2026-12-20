import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { eraseUserData } from '../utils/erasure';

/**
 * Permanently deletes the caller's account and everything stored about it.
 * The Auth record goes last so that a failed run can be retried while signed in.
 */
export const deleteAccount = onCall({ timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in to delete account.');
  }

  const { uid } = request.auth;
  try {
    await eraseUserData(uid);
    await admin.auth().deleteUser(uid);
  } catch (err) {
    console.error('Account deletion did not finish:', err);
    throw new HttpsError('internal', 'Your account could not be fully deleted. Please try again.');
  }

  return { success: true };
});
