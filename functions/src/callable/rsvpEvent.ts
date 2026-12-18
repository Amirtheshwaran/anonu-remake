import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { checkRateLimit } from '../utils/rateLimit';

interface RsvpEventData {
  postId: string;
  isGoing: boolean;
}

export const rsvpEvent = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Must be signed in to RSVP for an event.');
  }

  const { uid, token } = request.auth;
  if (!token.email_verified) {
    throw new HttpsError('permission-denied', 'University email must be verified to RSVP.');
  }

  const { postId, isGoing } = (request.data || {}) as RsvpEventData;
  if (typeof postId !== 'string' || !postId.trim() || typeof isGoing !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Expected string postId and boolean isGoing.');
  }

  const db = admin.firestore();
  const userSnap = await db.collection('users').doc(uid).get();
  const userData = userSnap.data() || {};
  if (userData.isBanned) {
    throw new HttpsError('permission-denied', 'Account is banned.');
  }
  if (userData.timeoutUntil && userData.timeoutUntil.toMillis() > Date.now()) {
    throw new HttpsError('permission-denied', 'Account is temporarily timed out.');
  }

  await checkRateLimit(uid, 'rsvp', 30);

  const postRef = db.collection('posts').doc(postId);
  const rsvpRef = postRef.collection('rsvps').doc(uid);

  let updatedRsvpCount = 0;

  await db.runTransaction(async (transaction) => {
    const postSnap = await transaction.get(postRef);
    if (!postSnap.exists) {
      throw new HttpsError('not-found', 'Event post not found.');
    }

    const postData = postSnap.data() || {};
    if (postData.type !== 'event' || !postData.eventData) {
      throw new HttpsError('invalid-argument', 'Target publication is not a campus event.');
    }
    if (postData.isHidden) {
      throw new HttpsError('failed-precondition', 'Cannot RSVP to a hidden event.');
    }
    if (postData.expiresAt && postData.expiresAt.toMillis() <= Date.now()) {
      throw new HttpsError('failed-precondition', 'Cannot RSVP to an expired event.');
    }
    if (postData.campusId && userData.campusId && postData.campusId !== userData.campusId) {
      throw new HttpsError('permission-denied', 'Cannot RSVP to another campus event.');
    }

    const currentRsvpSnap = await transaction.get(rsvpRef);
    const currentlyGoing = currentRsvpSnap.exists;
    const currentCount = postData.eventData?.rsvpCount || 0;

    if (isGoing && !currentlyGoing) {
      transaction.set(rsvpRef, {
        uid,
        isGoing: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      updatedRsvpCount = currentCount + 1;
      transaction.update(postRef, {
        'eventData.rsvpCount': updatedRsvpCount,
      });
    } else if (!isGoing && currentlyGoing) {
      transaction.delete(rsvpRef);
      updatedRsvpCount = Math.max(0, currentCount - 1);
      transaction.update(postRef, {
        'eventData.rsvpCount': updatedRsvpCount,
      });
    } else {
      updatedRsvpCount = currentCount;
    }
  });

  return {
    success: true,
    postId,
    isGoing,
    rsvpCount: updatedRsvpCount,
  };
});
