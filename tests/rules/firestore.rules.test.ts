import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import * as fs from 'fs';
import * as path from 'path';

describe('AnonU Firestore Security Rules', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rulesPath = path.resolve(__dirname, '../../firestore.rules');
    const rules = fs.readFileSync(rulesPath, 'utf8');

    testEnv = await initializeTestEnvironment({
      projectId: 'anonu-test-rules',
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080,
      },
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    if (testEnv) {
      await testEnv.clearFirestore();
    }
  });

  const dbFor = (uid: string, token: Record<string, unknown> = {}) =>
    testEnv.authenticatedContext(uid, { email_verified: true, ...token }).firestore();

  const seed = (docs: Record<string, Record<string, unknown>>) =>
    testEnv.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();
      await Promise.all(Object.entries(docs).map(([path, data]) => adminDb.doc(path).set(data)));
    });

  it('unauthenticated users cannot read posts', async () => {
    const unauthedDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(unauthedDb.collection('posts').get());
  });

  it('signed-in users can list visible posts, but not hidden ones', async () => {
    const posts = dbFor('user_123').collection('posts');
    await assertSucceeds(posts.where('isHidden', '==', false).get());
    await assertFails(posts.get());
    await assertFails(posts.where('isHidden', '==', true).get());
  });

  it('hidden posts open only for moderators and their author', async () => {
    await seed({
      'posts/hidden': { isHidden: true, content: 'call me on 704 555 0100' },
      'postAuthors/hidden': { uid: 'author' },
    });
    await assertFails(dbFor('user_123').doc('posts/hidden').get());
    await assertSucceeds(dbFor('author').doc('posts/hidden').get());
    await assertSucceeds(dbFor('mod', { isModerator: true }).doc('posts/hidden').get());
  });

  it('a missing post reads as missing instead of forbidden', async () => {
    await assertSucceeds(dbFor('user_123').doc('posts/nope').get());
  });

  it('hidden comments are for moderators only', async () => {
    await seed({
      'comments/shown': { postId: 'p', isHidden: false },
      'comments/hidden': { postId: 'p', isHidden: true },
    });
    const comments = dbFor('user_123').collection('comments').where('postId', '==', 'p');
    await assertSucceeds(comments.where('isHidden', '==', false).get());
    await assertFails(comments.get());
    await assertFails(dbFor('user_123').doc('comments/hidden').get());
    await assertSucceeds(dbFor('mod', { isModerator: true }).doc('comments/hidden').get());
  });

  it('regular users cannot read postAuthors private mapping', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(authedDb.collection('postAuthors').doc('post_1').get());
  });

  it('regular users cannot read commentAuthors private mapping', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(authedDb.collection('commentAuthors').doc('comment_1').get());
  });

  it('clients cannot create or update posts directly (server-only via Functions)', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('posts').doc('fake_post').set({
        content: 'Hacked direct post',
        authorUid: 'user_123',
      })
    );
  });

  it('clients cannot directly modify post score, counters, or isHidden', async () => {
    // Seed post via admin context
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('posts').doc('post_1').set({
        content: 'Original post',
        score: 5,
        upvotes: 5,
        downvotes: 0,
        isHidden: false,
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('posts').doc('post_1').update({
        score: 9999,
        isHidden: true,
      })
    );
  });

  describe('voting', () => {
    const vote = (uid: string, token = {}, voter = uid) =>
      dbFor(uid, token).doc(`posts/post_1/votes/${voter}`).set({ vote: true });

    beforeEach(() =>
      seed({
        'posts/post_1': { campusId: 'uncc', isHidden: false },
        'users/local': { campusId: 'uncc' },
        'users/banned': { campusId: 'uncc', isBanned: true },
        'users/visitor': { campusId: 'duke' },
      })
    );

    it('works for verified students on the same campus', async () => {
      await assertSucceeds(vote('local'));
    });

    it('is refused for unverified, banned and off-campus accounts', async () => {
      await assertFails(vote('local', { email_verified: false }));
      await assertFails(vote('banned'));
      await assertFails(vote('visitor'));
    });

    it('cannot be cast for someone else or on a hidden post', async () => {
      await assertFails(vote('local', {}, 'banned'));
      await seed({ 'posts/post_1': { campusId: 'uncc', isHidden: true } });
      await assertFails(vote('local'));
    });
  });

  it('users cannot read other users poll votes in pollVotes subcollection', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('posts').doc('post_1').collection('pollVotes').doc('other_user').set({
        optionIndex: 1,
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('posts').doc('post_1').collection('pollVotes').doc('other_user').get()
    );
  });

  it('users can read their own poll vote in pollVotes subcollection', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('posts').doc('post_1').collection('pollVotes').doc('user_123').set({
        optionIndex: 2,
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertSucceeds(
      authedDb.collection('posts').doc('post_1').collection('pollVotes').doc('user_123').get()
    );
  });

  it('users can read and create their own allowed account fields, not privileged ones', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', {
      email_verified: true,
      email: 'user@university.edu',
    }).firestore();
    await assertSucceeds(
      authedDb.collection('users').doc('user_123').set({
        uid: 'user_123',
        email: 'user@university.edu',
        campusId: 'uncc',
      })
    );
    await assertFails(
      authedDb.collection('users').doc('user_123').update({
        isModerator: true,
      })
    );
    await assertFails(
      authedDb.collection('users').doc('user_123').update({
        strikeCount: 0,
        isBanned: false,
      })
    );
    await assertFails(authedDb.collection('users').doc('user_123').delete());
  });

  it('users CANNOT read blockedAuthors subcollection or other users votes', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      const adminDb = adminContext.firestore();
      await adminDb
        .collection('users')
        .doc('user_123')
        .collection('blockedAuthors')
        .doc('target_uid')
        .set({ blockedAt: new Date() });
      await adminDb
        .collection('posts')
        .doc('post_1')
        .collection('votes')
        .doc('other_user')
        .set({ vote: true });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('users').doc('user_123').collection('blockedAuthors').doc('target_uid').get()
    );
    await assertFails(
      authedDb.collection('posts').doc('post_1').collection('votes').doc('other_user').get()
    );
  });

  it('users can read and remove their own blocks, but not add them', async () => {
    await seed({ 'users/user_123/blocks/post_1': { kind: 'post', postId: '1' } });
    const blocks = dbFor('user_123').collection('users/user_123/blocks');
    await assertSucceeds(blocks.get());
    await assertFails(dbFor('other').collection('users/user_123/blocks').get());
    await assertFails(blocks.doc('post_2').set({ kind: 'post', postId: '2' }));
    await assertSucceeds(blocks.doc('post_1').delete());
  });

  it('clients cannot write pollVotes or rsvps directly', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('posts').doc('post_1').collection('pollVotes').doc('user_123').set({ optionIndex: 0 })
    );
    await assertFails(
      authedDb.collection('posts').doc('post_1').collection('rsvps').doc('user_123').set({ isGoing: true })
    );
  });

  it('users CANNOT read another users private user account doc', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('users').doc('secret_user').set({
        email: 'secret@university.edu',
        pseudonym: 'Secret Agent',
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('users').doc('secret_user').get()
    );
  });

  it('users can read any public profile doc', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('profiles').doc('student_a').set({
        displayName: 'Student A',
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertSucceeds(
      authedDb.collection('profiles').doc('student_a').get()
    );
  });

  it('clients cannot create notifications directly', async () => {
    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(
      authedDb.collection('notifications').add({
        recipientUid: 'target_user',
        message: 'Fake notification',
      })
    );
  });

  it('users can only read notifications intended for them', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      const adminDb = adminContext.firestore();
      await adminDb.collection('notifications').doc('notif_1').set({
        recipientUid: 'user_123',
        message: 'Your post was upvoted',
        isRead: false,
      });
      await adminDb.collection('notifications').doc('notif_2').set({
        recipientUid: 'other_user',
        message: 'Other alert',
        isRead: false,
      });
    });

    const authedDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertSucceeds(
      authedDb.collection('notifications').doc('notif_1').get()
    );
    await assertFails(
      authedDb.collection('notifications').doc('notif_2').get()
    );
  });

  it('moderators can read reports, regular users cannot', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminContext) => {
      await adminContext.firestore().collection('reports').doc('report_1').set({
        reason: 'Spam',
        postId: 'post_1',
      });
    });

    const regularDb = testEnv.authenticatedContext('user_123', { email_verified: true }).firestore();
    await assertFails(regularDb.collection('reports').doc('report_1').get());

    const modDb = testEnv.authenticatedContext('mod_user', { email_verified: true, isModerator: true }).firestore();
    await assertSucceeds(modDb.collection('reports').doc('report_1').get());
  });
});
