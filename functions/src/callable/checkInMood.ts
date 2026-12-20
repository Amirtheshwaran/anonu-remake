import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { MOODS } from '../constants';
import { requireMember } from '../utils/member';

interface CheckInMoodData {
  mood: string;
}

export const checkInMood = onCall(async (request) => {
  const { uid, campusId } = await requireMember(request);

  const { mood } = (request.data || {}) as CheckInMoodData;
  if (!MOODS.includes(mood)) {
    throw new HttpsError('invalid-argument', 'Pick one of the listed moods.');
  }

  const db = admin.firestore();
  const userRef = db.collection('users').doc(uid);

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];
  const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
  const yesterdayStr = yesterday.toISOString().split('T')[0];

  let currentStreak = 1;
  let longestStreak = 1;

  await db.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    const userData = userSnap.data() || {};

    const lastMoodDate = userData.lastMoodDate as string | undefined;
    const oldCurrent = (userData.currentStreak as number) || 0;
    const oldLongest = (userData.longestStreak as number) || 0;

    if (lastMoodDate === todayStr) {
      // Already checked in today: keep streak
      currentStreak = oldCurrent;
      longestStreak = oldLongest;
    } else if (lastMoodDate === yesterdayStr) {
      // Consecutive day: increment streak
      currentStreak = oldCurrent + 1;
      longestStreak = Math.max(oldLongest, currentStreak);
    } else {
      // Reset streak
      currentStreak = 1;
      longestStreak = Math.max(oldLongest, 1);
    }

    // 1. Update user's private document
    transaction.set(
      userRef,
      {
        lastMood: mood,
        lastMoodDate: todayStr,
        currentStreak,
        longestStreak,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    // 2. Move this person's count on the public board. A second check-in on the
    // same day changes their answer instead of adding another one.
    const { increment, serverTimestamp } = admin.firestore.FieldValue;
    const previousMood = lastMoodDate === todayStr ? (userData.lastMood as string) : null;
    if (previousMood === mood) return;

    const counts: Record<string, FirebaseFirestore.FieldValue> = { [mood]: increment(1) };
    if (previousMood) counts[previousMood] = increment(-1);

    transaction.set(
      db.collection('moodDaily').doc(`${campusId}_${todayStr}`),
      { campusId, date: todayStr, counts, totalCheckins: increment(previousMood ? 0 : 1) },
      { merge: true }
    );

    for (const docId of [campusId, 'current']) {
      transaction.set(
        db.collection('moodLive').doc(docId),
        { counts, lastUpdated: serverTimestamp() },
        { merge: true }
      );
    }
  });

  return { success: true, currentStreak, longestStreak };
});
