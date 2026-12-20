import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';

export const RATE_LIMITED_ACTIONS = [
  'post',
  'comment',
  'rsvp',
  'appeal',
  'recomputeHotScores',
] as const;

export type RateLimitedAction = (typeof RATE_LIMITED_ACTIONS)[number];

export async function checkRateLimit(
  uid: string,
  action: RateLimitedAction,
  maxPerHour: number
): Promise<void> {
  const db = admin.firestore();
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const rateLimitRef = db.collection('rateLimits').doc(`${uid}_${action}`);

  await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(rateLimitRef);
    if (!doc.exists) {
      transaction.set(rateLimitRef, {
        timestamps: [now],
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return;
    }

    const data = doc.data() || {};
    const timestamps: number[] = (data.timestamps || []).filter(
      (ts: number) => now - ts < windowMs
    );

    if (timestamps.length >= maxPerHour) {
      throw new HttpsError(
        'resource-exhausted',
        `You have reached the limit of ${maxPerHour} per hour. Try again later.`
      );
    }

    timestamps.push(now);
    transaction.set(
      rateLimitRef,
      {
        timestamps,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  });
}
