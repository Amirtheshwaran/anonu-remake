import { addStudent, bucket, call, db, exists, reset, stageImage, student } from './helpers';
import { createPost } from '../../functions/src/callable/createPost';
import { createComment } from '../../functions/src/callable/createComment';
import { blockAuthor } from '../../functions/src/callable/blockAuthor';
import { checkInMood } from '../../functions/src/callable/checkInMood';
import { eraseUserData } from '../../functions/src/utils/erasure';

const ANA = 'uid-ana';
const BEN = 'uid-ben';

const anonymous = { content: 'Anyone else up?', identity: 'anonymous', type: 'text' };
const signed = { ...anonymous, identity: 'identified' };

async function post(uid: string, data: Record<string, unknown> = anonymous): Promise<string> {
  return (await call(createPost, student(uid), data)).postId;
}

async function comment(uid: string, postId: string, identity = 'anonymous'): Promise<string> {
  const data = { postId, content: 'Same here', identity };
  return (await call(createComment, student(uid), data)).commentId;
}

beforeEach(async () => {
  await reset();
  await Promise.all([ANA, BEN].map((uid) => addStudent(uid)));
});

describe('who can post', () => {
  it.each([
    ['an unverified address', student(ANA, { email_verified: false })],
    ['a verified address outside the campus list', student(ANA, { email: 'someone@gmail.com' })],
    ['a guest with no email', student(ANA, { email: undefined })],
  ])('rejects %s', async (_, auth) => {
    await expect(call(createPost, auth, anonymous)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('rejects banned and timed-out accounts', async () => {
    await addStudent(ANA, { isBanned: true });
    await addStudent(BEN, { timeoutUntil: new Date(Date.now() + 60_000) });
    await expect(post(ANA)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(post(BEN)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('takes the campus from the email, not the stored profile', async () => {
    await addStudent(ANA, { campusId: 'duke' });
    const snap = await db.collection('posts').doc(await post(ANA)).get();
    expect(snap.data()?.campusId).toBe('uncc');
  });

  it('keeps comments inside the campus', async () => {
    const postId = await post(ANA);
    const visitor = student(BEN, { email: 'someone@duke.edu' });
    const data = { postId, content: 'hi', identity: 'anonymous' };
    await expect(call(createComment, visitor, data)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});

describe('post images', () => {
  it('publishes staged images without naming the uploader', async () => {
    await stageImage(ANA, 'cat.jpg');
    const postId = await post(ANA, { ...anonymous, type: 'image', stagedImages: ['cat.jpg'] });

    const data = (await db.collection('posts').doc(postId).get()).data();
    expect(data?.imageUrls).toEqual([expect.stringContaining(`postImages%2F${postId}%2F0.jpg`)]);
    expect(JSON.stringify(data)).not.toContain(ANA);
    expect((await bucket.file(`postImages/${postId}/0.jpg`).exists())[0]).toBe(true);
    expect((await bucket.file('uploads/uid-ana/cat.jpg').exists())[0]).toBe(false);
  });

  it.each(['https://evil.example/pixel.png', '../uid-ben/cat.jpg', 'cat.svg'])(
    'refuses %s as an image name',
    async (name) => {
      await expect(post(ANA, { ...anonymous, stagedImages: [name] })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    }
  );

  it("cannot attach someone else's staged image", async () => {
    await stageImage(BEN, 'cat.jpg');
    await expect(post(ANA, { ...anonymous, stagedImages: ['cat.jpg'] })).rejects.toMatchObject({
      code: 'not-found',
    });
  });
});

describe('masks', () => {
  it('never stores a mask next to a real name', async () => {
    const postId = await post(ANA);
    const mask = (await db.collection('posts').doc(postId).get()).data()?.pseudonym;
    const reply = (await db.collection('comments').doc(await comment(ANA, postId, 'identified')).get()).data();

    expect(mask).toBeTruthy();
    expect(reply?.displayName).toBe('Real uid-ana');
    expect(reply?.pseudonym).toBeNull();
  });
});

describe('blocking', () => {
  const blocksOf = async (uid: string) =>
    (await db.collection('users').doc(uid).collection('blocks').get()).docs.map((doc) => {
      const { blockedAt, ...entry } = doc.data();
      return entry;
    });

  it("does not reveal an anonymous author's other posts", async () => {
    const target = await post(ANA);
    await post(ANA);
    await post(ANA, signed);

    await call(blockAuthor, student(BEN), { postId: target });

    expect(await blocksOf(BEN)).toEqual([{ kind: 'post', postId: target }]);
    const collections = await db.collection('users').doc(BEN).listCollections();
    expect(collections.map((collection) => collection.id)).toEqual(['blocks']);
  });

  it('blocks a signed author by their public profile', async () => {
    await call(blockAuthor, student(BEN), { postId: await post(ANA, signed) });
    expect(await blocksOf(BEN)).toEqual([{ kind: 'profile', profileId: ANA }]);
  });

  it('blocks an anonymous commenter inside that thread only', async () => {
    const postId = await post(BEN);
    const commentId = await comment(ANA, postId);
    const { pseudonym } = (await db.collection('comments').doc(commentId).get()).data() || {};

    await call(blockAuthor, student(BEN), { commentId });
    expect(await blocksOf(BEN)).toEqual([{ kind: 'thread', postId, pseudonym }]);
  });

  it('cannot block yourself', async () => {
    await expect(call(blockAuthor, student(ANA), { postId: await post(ANA) })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });
});

describe('mood board', () => {
  const board = async () => (await db.collection('moodLive').doc('uncc').get()).data()?.counts;

  it('counts each student once a day', async () => {
    await call(checkInMood, student(ANA), { mood: 'Hyped' });
    await call(checkInMood, student(BEN), { mood: 'Hyped' });
    expect(await board()).toEqual({ Hyped: 2 });

    await call(checkInMood, student(ANA), { mood: 'Tired' });
    await call(checkInMood, student(ANA), { mood: 'Tired' });
    expect(await board()).toEqual({ Hyped: 1, Tired: 1 });
  });

  it('refuses free text', async () => {
    await expect(call(checkInMood, student(ANA), { mood: 'visit evil.example' })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });
});

describe('account deletion', () => {
  it('erases one account and leaves everyone else alone', async () => {
    await stageImage(ANA, 'cat.jpg');
    await stageImage(ANA, 'abandoned.jpg');
    const anaPost = await post(ANA, { ...signed, type: 'image', stagedImages: ['cat.jpg'] });
    const benPost = await post(BEN);
    const anaReply = await comment(ANA, benPost, 'identified');
    const benReply = await comment(BEN, benPost);
    await db.doc('users/uid-ana/bookmarks/x').set({ postId: benPost });
    await db.doc('users/uid-ana/strikes/y').set({ reason: 'spam' });

    await eraseUserData(ANA);

    const traces = ['users/uid-ana', 'users/uid-ana/bookmarks/x', 'users/uid-ana/strikes/y', 'profiles/uid-ana'];
    traces.push(`postAuthors/${anaPost}`, `commentAuthors/${anaReply}`, 'rateLimits/uid-ana_post');
    for (const path of traces) expect([path, await exists(path)]).toEqual([path, false]);

    const [files] = await bucket.getFiles();
    expect(files.map((file) => file.name)).toEqual([]);

    expect((await db.doc(`posts/${anaPost}`).get()).data()).toMatchObject({
      content: '',
      displayName: null,
      authorProfileId: null,
      imageUrls: [],
      isHidden: true,
    });
    expect((await db.doc(`comments/${anaReply}`).get()).data()).toMatchObject({
      content: '[deleted]',
      displayName: null,
      authorProfileId: null,
    });
    // Ben's inbox quoted Ana's signed reply.
    expect((await db.collection('notifications').get()).size).toBe(0);

    for (const path of ['users/uid-ben', `posts/${benPost}`, `comments/${benReply}`, `postAuthors/${benPost}`]) {
      expect([path, await exists(path)]).toEqual([path, true]);
    }
  });
});
