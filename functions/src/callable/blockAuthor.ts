import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

interface BlockAuthorData {
  postId?: string;
  commentId?: string;
}

const MAX_BATCH_OPS = 450;

export const blockAuthor = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in to block an author.');
  }

  const blockerUid = request.auth.uid;
  const data: BlockAuthorData = request.data || {};

  if (!data.postId && !data.commentId) {
    throw new HttpsError('invalid-argument', 'Must provide either postId or commentId.');
  }

  const db = admin.firestore();
  let targetAuthorUid: string | null = null;
  const directPostId = typeof data.postId === 'string' ? data.postId : null;

  if (directPostId) {
    const authorSnap = await db.collection('postAuthors').doc(directPostId).get();
    if (authorSnap.exists) {
      targetAuthorUid = authorSnap.data()?.uid || null;
    }
  } else if (typeof data.commentId === 'string') {
    const commentAuthorSnap = await db.collection('commentAuthors').doc(data.commentId).get();
    if (commentAuthorSnap.exists) {
      targetAuthorUid = commentAuthorSnap.data()?.uid || null;
    }
  }

  if (!targetAuthorUid) {
    throw new HttpsError('not-found', 'Could not locate author record to block.');
  }

  if (targetAuthorUid === blockerUid) {
    throw new HttpsError('invalid-argument', 'You cannot block yourself.');
  }

  const now = admin.firestore.FieldValue.serverTimestamp();

  // Stored in server-only blockedAuthors (rules deny client reads/writes to prevent UID disclosure)
  await db
    .collection('users')
    .doc(blockerUid)
    .collection('blockedAuthors')
    .doc(targetAuthorUid)
    .set({
      blockedAt: now,
    });

  // Snapshot existing posts by this author into the blocker's private blockedPosts list
  const authoredPostsSnap = await db
    .collection('postAuthors')
    .where('uid', '==', targetAuthorUid)
    .get();

  const postIds = new Set<string>(authoredPostsSnap.docs.map((doc) => doc.id));
  if (directPostId) {
    postIds.add(directPostId);
  }

  const refs = Array.from(postIds);
  for (let i = 0; i < refs.length; i += MAX_BATCH_OPS) {
    const batch = db.batch();
    for (const postId of refs.slice(i, i + MAX_BATCH_OPS)) {
      const ref = db
        .collection('users')
        .doc(blockerUid)
        .collection('blockedPosts')
        .doc(postId);
      batch.set(ref, { postId, blockedAt: now });
    }
    await batch.commit();
  }

  return { success: true, blockedCount: refs.length };
});
