import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { requireMember, requireOpenPost } from '../utils/member';
import { checkRateLimit } from '../utils/rateLimit';

interface RsvpEventData {
  postId: string;
  isGoing: boolean;
}

export const rsvpEvent = onCall(async (request) => {
  const { uid, campusId } = await requireMember(request);

  const { postId, isGoing } = (request.data || {}) as RsvpEventData;
  if (typeof postId !== 'string' || !postId.trim() || typeof isGoing !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Expected string postId and boolean isGoing.');
  }

  const db = admin.firestore();
  await checkRateLimit(uid, 'rsvp', 30);

  const postRef = db.collection('posts').doc(postId);
  const rsvpRef = postRef.collection('rsvps').doc(uid);

  let updatedRsvpCount = 0;

  await db.runTransaction(async (transaction) => {
    const postData = requireOpenPost((await transaction.get(postRef)).data(), campusId);
    if (postData.type !== 'event' || !postData.eventData) {
      throw new HttpsError('invalid-argument', 'Target publication is not a campus event.');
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
