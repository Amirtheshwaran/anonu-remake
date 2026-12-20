import { CommentModel, PostModel } from '../types/post';

/** What this user has blocked. Entries mirror functions/src/callable/blockAuthor.ts. */
export interface BlockList {
  posts: Set<string>;
  profiles: Set<string>;
  threads: Set<string>;
}

const threadKey = (postId: string, pseudonym: string) => `${postId}:${pseudonym}`;

export function parseBlocks(entries: Array<Record<string, any>> = []): BlockList {
  const blocks: BlockList = { posts: new Set(), profiles: new Set(), threads: new Set() };
  entries.forEach((entry) => {
    if (entry.kind === 'post') blocks.posts.add(entry.postId);
    if (entry.kind === 'profile') blocks.profiles.add(entry.profileId);
    if (entry.kind === 'thread') blocks.threads.add(threadKey(entry.postId, entry.pseudonym));
  });
  return blocks;
}

export function isPostBlocked(
  post: Pick<PostModel, 'id' | 'authorProfileId'>,
  blocks: BlockList
): boolean {
  return (
    blocks.posts.has(post.id) ||
    Boolean(post.authorProfileId && blocks.profiles.has(post.authorProfileId))
  );
}

export function isCommentBlocked(
  comment: Pick<CommentModel, 'postId' | 'pseudonym' | 'identity' | 'authorProfileId'>,
  blocks: BlockList
): boolean {
  // A signed comment is matched by profile only. Its thread pseudonym stays out
  // of it, so blocking a mask never reveals the name of the person behind it.
  if (comment.identity === 'identified') {
    return Boolean(comment.authorProfileId && blocks.profiles.has(comment.authorProfileId));
  }
  return blocks.threads.has(threadKey(comment.postId, comment.pseudonym));
}

/** Confirmation copy that says what will actually disappear. */
export function blockMessage(target: PostModel | CommentModel | null): string {
  if (target?.identity === 'identified') {
    return 'You will stop seeing everything this person posts under their name. They will not be notified.';
  }
  const hidden =
    target && 'postId' in target
      ? 'Replies from this mask will be hidden in this thread.'
      : 'This post will be hidden.';
  return `${hidden} Their other anonymous posts stay visible, because hiding them would show you which ones they wrote. They will not be notified.`;
}
