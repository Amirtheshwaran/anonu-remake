import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

interface BlockAuthorData {
  postId?: string;
  commentId?: string;
}

/**
 * Adds an entry to the caller's block list.
 *
 * The client can read this list, so an entry only ever holds what the caller can
 * already see: the post, the pseudonym inside one thread, or a public profile.
 * Hiding everything an anonymous author wrote would tell the blocker which other
 * posts are theirs, including any they signed with their real name.
 */
export const blockAuthor = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in to block an author.');
  }

  const { uid } = request.auth;
  const { postId, commentId } = (request.data || {}) as BlockAuthorData;
  const isComment = typeof commentId === 'string' && commentId.length > 0;
  const contentId = isComment ? commentId : postId;
  if (typeof contentId !== 'string' || !contentId) {
    throw new HttpsError('invalid-argument', 'Must provide either postId or commentId.');
  }

  const db = admin.firestore();
  const [contentSnap, authorSnap] = await Promise.all([
    db.collection(isComment ? 'comments' : 'posts').doc(contentId).get(),
    db.collection(isComment ? 'commentAuthors' : 'postAuthors').doc(contentId).get(),
  ]);

  const content = contentSnap.data();
  if (!content) {
    throw new HttpsError('not-found', 'That content no longer exists.');
  }
  if (authorSnap.data()?.uid === uid) {
    throw new HttpsError('invalid-argument', 'You cannot block yourself.');
  }

  const blocks = db.collection('users').doc(uid).collection('blocks');
  const blockedAt = admin.firestore.FieldValue.serverTimestamp();

  if (content.identity === 'identified' && content.authorProfileId) {
    await blocks
      .doc(`profile_${content.authorProfileId}`)
      .set({ kind: 'profile', profileId: content.authorProfileId, blockedAt });
  } else if (isComment) {
    const { postId: threadId, pseudonym = 'Campus Member' } = content;
    await blocks
      .doc(`thread_${threadId}_${pseudonym.replace(/\W+/g, '-')}`)
      .set({ kind: 'thread', postId: threadId, pseudonym, blockedAt });
  } else {
    await blocks.doc(`post_${contentId}`).set({ kind: 'post', postId: contentId, blockedAt });
  }

  return { success: true };
});
