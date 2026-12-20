import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { getCampusByEmail } from './campus';

export interface Member {
  uid: string;
  campusId: string;
  userData: FirebaseFirestore.DocumentData;
}

/**
 * Shared gate for every callable that writes campus content.
 *
 * Campus comes from the verified email on the auth token, never from the client
 * or from a stored default, so an address outside the allowlist cannot post.
 */
export async function requireMember(request: CallableRequest<unknown>): Promise<Member> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'You need to be signed in to do this.');
  }

  const { uid, token } = request.auth;
  const isEmulated = process.env.FUNCTIONS_EMULATOR === 'true';

  if (!token.email_verified && !isEmulated) {
    throw new HttpsError('permission-denied', 'Verify your university email first.');
  }

  const campus = token.email ? getCampusByEmail(token.email) : null;
  if (!campus) {
    throw new HttpsError('permission-denied', 'A supported university email is required.');
  }

  const snap = await admin.firestore().collection('users').doc(uid).get();
  const userData = snap.data() || {};

  if (userData.isBanned) {
    throw new HttpsError(
      'permission-denied',
      'Your account has been permanently suspended for repeated policy violations.'
    );
  }

  const timeoutUntil: FirebaseFirestore.Timestamp | undefined = userData.timeoutUntil;
  if (timeoutUntil && timeoutUntil.toMillis() > Date.now()) {
    throw new HttpsError(
      'permission-denied',
      `Your account is restricted until ${timeoutUntil.toDate().toISOString()} due to active strikes.`
    );
  }

  if (!userData.rulesAcceptedAt && !isEmulated) {
    throw new HttpsError('failed-precondition', 'Accept the community rules first.');
  }

  return { uid, campusId: campus.campusId, userData };
}

/** Rejects content that is hidden, expired, or belongs to another campus. */
export function requireOpenPost(
  post: FirebaseFirestore.DocumentData | undefined,
  campusId: string
): FirebaseFirestore.DocumentData {
  if (!post) {
    throw new HttpsError('not-found', 'Post not found.');
  }
  if (post.campusId && post.campusId !== campusId) {
    throw new HttpsError('permission-denied', 'This post belongs to another campus.');
  }
  if (post.isHidden) {
    throw new HttpsError('failed-precondition', 'This post is no longer available.');
  }
  if (post.expiresAt && post.expiresAt.toMillis() <= Date.now()) {
    throw new HttpsError('failed-precondition', 'This post has expired.');
  }
  return post;
}
