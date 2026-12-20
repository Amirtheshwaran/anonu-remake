import * as admin from 'firebase-admin';
import { deletePostImages } from './postImages';
import { RATE_LIMITED_ACTIONS } from './rateLimit';

const ERASED_AUTHOR = {
  identity: 'anonymous',
  pseudonym: 'Deleted',
  authorProfileId: null,
  displayName: null,
};

const ERASED_POST = {
  ...ERASED_AUTHOR,
  avatarUrl: null,
  content: '',
  tags: [],
  imageUrls: [],
  poll: null,
  eventData: null,
  isHidden: true,
};

/**
 * Removes everything stored about a user except their Auth record.
 *
 * Posts are emptied and hidden, along with reposts that copied them. Comments
 * become "[deleted]" so replies from other people still make sense. The private
 * author mappings go last for each item: if a run fails halfway, the next one
 * can still find what is left.
 */
export async function eraseUserData(uid: string): Promise<void> {
  const db = admin.firestore();
  const bucket = admin.storage().bucket();

  const authoredPosts = await db.collection('postAuthors').where('uid', '==', uid).get();
  for (const mapping of authoredPosts.docs) {
    const postRef = db.collection('posts').doc(mapping.id);
    const reposts = await db.collection('posts').where('originalPostId', '==', mapping.id).get();

    const writer = db.bulkWriter();
    if ((await postRef.get()).exists) writer.update(postRef, ERASED_POST);
    reposts.docs.forEach((repost) =>
      writer.update(repost.ref, {
        content: '',
        tags: [],
        imageUrls: [],
        originalAuthorPseudonym: 'Deleted',
        isHidden: true,
      })
    );
    await writer.close();

    await deletePostImages(mapping.id);
    await mapping.ref.delete();
  }

  const authoredComments = await db.collection('commentAuthors').where('uid', '==', uid).get();
  for (const mapping of authoredComments.docs) {
    const commentRef = db.collection('comments').doc(mapping.id);
    // The recipient's notification quotes the comment, so it goes too.
    const quotes = await db.collection('notifications').where('commentId', '==', mapping.id).get();

    const writer = db.bulkWriter();
    if ((await commentRef.get()).exists) {
      writer.update(commentRef, { ...ERASED_AUTHOR, content: '[deleted]' });
    }
    quotes.docs.forEach((quote) => writer.delete(quote.ref));
    await writer.close();

    await mapping.ref.delete();
  }

  const [inbox, appeals, rsvps] = await Promise.all([
    db.collection('notifications').where('recipientUid', '==', uid).get(),
    db.collection('appeals').where('uid', '==', uid).get(),
    db.collectionGroup('rsvps').where('uid', '==', uid).get(),
  ]);

  const writer = db.bulkWriter();
  [...inbox.docs, ...appeals.docs, ...rsvps.docs].forEach((doc) => writer.delete(doc.ref));
  RATE_LIMITED_ACTIONS.forEach((action) =>
    writer.delete(db.collection('rateLimits').doc(`${uid}_${action}`))
  );
  writer.delete(db.collection('profiles').doc(uid));
  await writer.close();

  await Promise.all([
    bucket.deleteFiles({ prefix: `uploads/${uid}/` }),
    bucket.deleteFiles({ prefix: `avatars/${uid}/` }),
  ]);

  // Takes the subcollections with it: bookmarks, blocks, strikes, check-ins.
  await db.recursiveDelete(db.collection('users').doc(uid));
}
