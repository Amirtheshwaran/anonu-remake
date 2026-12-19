import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

interface SetModeratorData {
  targetUid: string;
  isModerator: boolean;
}

export const setModeratorClaim = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required to assign moderator claims.');
  }

  if (!request.auth.token.isAdmin) {
    throw new HttpsError('permission-denied', 'Only administrators can assign moderator privileges.');
  }

  const { targetUid, isModerator } = (request.data || {}) as SetModeratorData;
  if (typeof targetUid !== 'string' || !targetUid.trim() || typeof isModerator !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Expected string targetUid and boolean isModerator.');
  }

  const userRecord = await admin.auth().getUser(targetUid);
  const nextClaims = { ...(userRecord.customClaims || {}), isModerator };
  await admin.auth().setCustomUserClaims(targetUid, nextClaims);

  if (!isModerator) {
    await admin.auth().revokeRefreshTokens(targetUid);
  }

  await admin
    .firestore()
    .collection('users')
    .doc(targetUid)
    .set({ isModerator }, { merge: true });

  await admin.firestore().collection('moderatorAuditLog').add({
    moderatorUid: request.auth.uid,
    action: isModerator ? 'grant_moderator' : 'revoke_moderator',
    targetUid,
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { success: true, targetUid, isModerator };
});
