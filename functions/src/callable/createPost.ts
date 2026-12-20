import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { MAX_POST_LENGTH, MAX_TAGS, MAX_POLL_OPTIONS } from '../constants';
import { requireMember } from '../utils/member';
import { deletePostImages, publishStagedImages } from '../utils/postImages';
import { generatePostPseudonym } from '../utils/pseudonym';
import { checkRateLimit } from '../utils/rateLimit';
import { screenContent } from '../utils/moderation';

interface CreatePostData {
  content: string;
  identity: 'anonymous' | 'identified';
  type: 'text' | 'poll' | 'image' | 'event';
  channel?: string;
  tags?: string[];
  stagedImages?: string[];
  poll?: {
    options: string[];
    durationHours?: number;
  };
  eventData?: {
    title: string;
    eventTime: string | number;
    location: string;
  };
  timeLimitHours?: number | null;
}

const POST_TYPES = ['text', 'poll', 'image', 'event'];
const IDENTITIES = ['anonymous', 'identified'];

export const createPost = onCall(async (request) => {
  const { uid, campusId } = await requireMember(request);

  // Rate limit: 10 posts per hour
  await checkRateLimit(uid, 'post', 10);

  const data: CreatePostData = request.data;
  const content = (data.content || '').trim();

  if (!content) {
    throw new HttpsError('invalid-argument', 'Post content cannot be empty.');
  }
  if (content.length > MAX_POST_LENGTH) {
    throw new HttpsError('invalid-argument', `Post exceeds max length of ${MAX_POST_LENGTH} characters.`);
  }

  if (!IDENTITIES.includes(data.identity) || !POST_TYPES.includes(data.type)) {
    throw new HttpsError('invalid-argument', 'Unknown post type or identity.');
  }

  const db = admin.firestore();

  // Run automated screening (PII regex, crisis signals, toxicity)
  const screening = screenContent(content);
  const isHidden = screening.action === 'auto_hide';

  const tags = (data.tags || []).slice(0, MAX_TAGS).map((t) => t.toLowerCase().trim().replace(/^#/, ''));

  // Validate Poll
  let pollData = null;
  if (data.type === 'poll' && data.poll) {
    const options = (data.poll.options || [])
      .map((o) => o.trim())
      .filter((o) => o.length > 0);
    if (options.length < 2 || options.length > MAX_POLL_OPTIONS) {
      throw new HttpsError('invalid-argument', 'Poll must have between 2 and 4 options.');
    }

    const durationHours = data.poll.durationHours || 24;
    const endsAt = new Date(Date.now() + durationHours * 3600 * 1000);

    const initialVotes: Record<string, number> = {};
    options.forEach((_, idx) => {
      initialVotes[idx.toString()] = 0;
    });

    pollData = {
      options,
      votes: initialVotes,
      endsAt: admin.firestore.Timestamp.fromDate(endsAt),
    };
  }

  const allowedChannels = ['General', 'Classes', 'Housing', 'Marketplace', 'Events', 'LostAndFound'];
  const channel = data.channel && allowedChannels.includes(data.channel) ? data.channel : 'General';

  // Validate Event
  let eventData = null;
  if (data.type === 'event') {
    if (data.identity !== 'identified') {
      throw new HttpsError(
        'invalid-argument',
        'Campus events must be published under your verified identity to prevent fraudulent assemblies.'
      );
    }
    if (!data.eventData || !data.eventData.title?.trim() || !data.eventData.location?.trim()) {
      throw new HttpsError(
        'invalid-argument',
        'Event posts must include a title, event date/time, and campus location.'
      );
    }

    const eventDate = new Date(data.eventData.eventTime);
    if (isNaN(eventDate.getTime())) {
      throw new HttpsError('invalid-argument', 'Invalid event date/time format.');
    }

    eventData = {
      title: data.eventData.title.trim().slice(0, 100),
      eventTime: admin.firestore.Timestamp.fromDate(eventDate),
      location: data.eventData.location.trim().slice(0, 100),
      rsvpCount: 0,
    };
  }

  // Calculate Expiration
  let expiresAt = null;
  if (data.timeLimitHours && data.timeLimitHours > 0) {
    expiresAt = admin.firestore.Timestamp.fromDate(
      new Date(Date.now() + data.timeLimitHours * 3600 * 1000)
    );
  }

  const postRef = db.collection('posts').doc();
  const postId = postRef.id;

  // One mask per person per thread. Signed posts carry none: the author's
  // anonymous comments below would share it and give them away.
  const pseudonym = data.identity === 'anonymous' ? generatePostPseudonym(uid, postId) : null;

  // Handle identified profile
  let displayName: string | null = null;
  let avatarUrl: string | null = null;
  let authorProfileId: string | null = null;

  if (data.identity === 'identified') {
    authorProfileId = uid;
    const profileSnap = await db.collection('profiles').doc(uid).get();
    if (profileSnap.exists) {
      const pData = profileSnap.data() || {};
      displayName = pData.displayName || null;
      avatarUrl = pData.avatarUrl || null;
    }
  }

  const imageUrls = await publishStagedImages(uid, postId, data.stagedImages);
  const now = admin.firestore.FieldValue.serverTimestamp();

  // Transaction: write private author mapping and public post document
  const writePost = db.runTransaction(async (transaction) => {
    // 1. Private author mapping (restricted to Admin/Functions)
    const authorRef = db.collection('postAuthors').doc(postId);
    transaction.set(authorRef, {
      uid,
      campusId,
      createdAt: now,
    });

    // 2. Public post document (NO authorUid)
    transaction.set(postRef, {
      campusId,
      channel,
      identity: data.identity,
      pseudonym,
      authorProfileId,
      displayName,
      avatarUrl,
      content,
      type: data.type,
      tags,
      imageUrls,
      poll: pollData,
      eventData,
      upvotes: 0,
      downvotes: 0,
      score: 0,
      hotScore: 0,
      commentCount: 0,
      repostCount: 0,
      createdAt: now,
      expiresAt,
      isHidden,
      isRepost: false,
    });

    // 3. Increment author's post count in private user document
    const userRef = db.collection('users').doc(uid);
    transaction.set(
      userRef,
      {
        postCount: admin.firestore.FieldValue.increment(1),
        updatedAt: now,
      },
      { merge: true }
    );
  });

  try {
    await writePost;
  } catch (err) {
    if (imageUrls.length > 0) await deletePostImages(postId);
    throw err;
  }

  // 4. If flagged or crisis, enqueue report for moderators
  if (screening.action !== 'publish' || screening.isCrisis) {
    await db.collection('reports').add({
      postId,
      campusId,
      reason: screening.flagReason || (screening.isCrisis ? 'Crisis Signal' : 'Automated Policy Match'),
      severity: screening.severity,
      status: 'pending',
      screeningScores: screening.toxicityScores,
      createdAt: now,
    });
  }

  return {
    postId,
    pseudonym,
    campusId,
    isHidden,
    isCrisis: screening.isCrisis,
    supportResources: screening.isCrisis
      ? {
          lifeline: '988 (Call or Text)',
          crisisTextLine: 'Text HOME to 741741',
          onlineChat: '988lifeline.org/chat',
          campusHealth: 'Student Health & Psychological Counseling Center',
        }
      : null,
  };
});
