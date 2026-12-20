import { blockMessage, isCommentBlocked, isPostBlocked, parseBlocks } from '../../src/utils/blocks';
import { CommentModel, PostModel } from '../../src/types/post';

const blocks = parseBlocks([
  { kind: 'post', postId: 'p1' },
  { kind: 'profile', profileId: 'alex' },
  { kind: 'thread', postId: 'p2', pseudonym: 'Cyan Kestrel' },
]);

const post = (fields: Partial<PostModel>) => ({ id: 'x', ...fields }) as PostModel;
const comment = (fields: Partial<CommentModel>) =>
  ({ postId: 'p2', identity: 'anonymous', pseudonym: 'Cyan Kestrel', ...fields }) as CommentModel;

describe('block list', () => {
  it('hides the blocked post and everything from a blocked profile', () => {
    expect(isPostBlocked(post({ id: 'p1' }), blocks)).toBe(true);
    expect(isPostBlocked(post({ authorProfileId: 'alex' }), blocks)).toBe(true);
    expect(isPostBlocked(post({ authorProfileId: null }), blocks)).toBe(false);
  });

  it('hides a mask only inside the thread where it was blocked', () => {
    expect(isCommentBlocked(comment({}), blocks)).toBe(true);
    expect(isCommentBlocked(comment({ postId: 'p3' }), blocks)).toBe(false);
  });

  it('never matches a signed comment by its mask', () => {
    const signed = comment({ identity: 'identified', authorProfileId: 'sam' });
    expect(isCommentBlocked(signed, blocks)).toBe(false);
    expect(isCommentBlocked({ ...signed, authorProfileId: 'alex' }, blocks)).toBe(true);
  });

  it('tells the user what will actually disappear', () => {
    expect(blockMessage(post({ identity: 'identified' }))).toMatch(/under their name/);
    expect(blockMessage(post({ identity: 'anonymous' }))).toMatch(/^This post will be hidden/);
    expect(blockMessage(comment({}))).toMatch(/^Replies from this mask/);
  });
});
