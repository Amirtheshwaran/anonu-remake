import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { requireMember, requireOpenPost } from '../utils/member';
import { generatePostPseudonym } from '../utils/pseudonym';
import { checkRateLimit } from '../utils/rateLimit';

interface RepostData {
  postId: string;
}

export const repostPost = onCall(async (request) => {
  const { uid, campusId } = await requireMember(request);

  const { postId } = (request.data || {}) as RepostData;
  if (typeof postId !== 'string' || !postId.trim()) {
    throw new HttpsError('invalid-argument', 'Missing postId.');
  }

  const db = admin.firestore();
  await checkRateLimit(uid, 'post', 10);

  const originalRef = db.collection('posts').doc(postId);
  const orig = requireOpenPost((await originalRef.get()).data(), campusId);
  if (orig.type === 'poll') {
    throw new HttpsError('failed-precondition', 'Poll posts cannot be reposted directly.');
  }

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
