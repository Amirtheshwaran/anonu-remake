import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { generatePostPseudonym } from '../utils/pseudonym';
import { checkRateLimit } from '../utils/rateLimit';

interface RepostData {
  postId: string;
}

export const repostPost = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in to repost.');
  }

  const { uid, token } = request.auth;
  if (!token.email_verified) {
    throw new HttpsError('permission-denied', 'University email must be verified to repost.');
  }

  const { postId } = (request.data || {}) as RepostData;
  if (typeof postId !== 'string' || !postId.trim()) {
    throw new HttpsError('invalid-argument', 'Missing postId.');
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
  if (!userData.rulesAcceptedAt) {
    throw new HttpsError('failed-precondition', 'Community rules must be accepted before posting.');
  }

  await checkRateLimit(uid, 'post', 10);

  const originalRef = db.collection('posts').doc(postId);
  const originalSnap = await originalRef.get();
  if (!originalSnap.exists) {
    throw new HttpsError('not-found', 'Original publication not found.');
  }

  const orig = originalSnap.data() || {};
  if (orig.isHidden) {
    throw new HttpsError('failed-precondition', 'Cannot repost a hidden publication.');
  }
  if (orig.expiresAt && orig.expiresAt.toMillis() <= Date.now()) {
    throw new HttpsError('failed-precondition', 'Cannot repost an expired publication.');
  }
  if (orig.type === 'poll') {
    throw new HttpsError('failed-precondition', 'Poll posts cannot be reposted directly.');
  }
  if (orig.campusId && userData.campusId && orig.campusId !== userData.campusId) {
    throw new HttpsError('permission-denied', 'Cross-campus reposts are not permitted.');
  }

  const campusId = orig.campusId || userData.campusId || null;
  const newPostRef = db.collection('posts').doc();
  const newPostId = newPostRef.id;
  const pseudonym = generatePostPseudonym(uid, newPostId);
  const now = admin.firestore.FieldValue.serverTimestamp();

  await db.runTransaction(async (transaction) => {
    const authorRef = db.collection('postAuthors').doc(newPostId);
    transaction.set(authorRef, {
      uid,
      campusId,
      createdAt: now,
      isRepostOf: postId,
    });

    transaction.set(newPostRef, {
      identity: 'anonymous',
      pseudonym,
      authorProfileId: null,
      displayName: null,
      avatarUrl: null,
      campusId,
      content: orig.content,
      type: orig.type || 'text',
      tags: orig.tags || [],
      imageUrls: orig.imageUrls || [],
      poll: null,
      upvotes: 0,
      downvotes: 0,
      score: 0,
      hotScore: 0,
      commentCount: 0,
      repostCount: 0,
      createdAt: now,
      expiresAt: orig.expiresAt || null,
      isHidden: false,
      isRepost: true,
      originalPostId: postId,
      originalAuthorPseudonym: orig.pseudonym || 'Anonymous',
    });

    transaction.update(originalRef, {
      repostCount: admin.firestore.FieldValue.increment(1),
    });
  });

  try {
    const origAuthorSnap = await db.collection('postAuthors').doc(postId).get();
    if (origAuthorSnap.exists) {
      const origAuthorUid = origAuthorSnap.data()?.uid;
      if (origAuthorUid && origAuthorUid !== uid) {
        await db.collection('notifications').add({
          recipientUid: origAuthorUid,
          type: 'repost',
          message: `@${pseudonym} reposted your publication on campus.`,
          postId,
          postPreview: orig.content ? orig.content.slice(0, 60) : null,
          isRead: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }
  } catch (err) {
    console.error('Error sending repost alert:', err);
  }

  return { newPostId, pseudonym };
});
