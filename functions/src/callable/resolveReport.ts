import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { hashIdentifierForAudit } from '../utils/pseudonym';

const VALID_ACTIONS = new Set(['dismiss', 'hide', 'restore', 'strike']);

interface ResolveReportData {
  reportId: string;
  action: 'dismiss' | 'hide' | 'restore' | 'strike';
  reason?: string;
}

export const resolveReport = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be signed in.');
  }

  const { uid, token } = request.auth;
  if (token.isModerator !== true) {
    throw new HttpsError('permission-denied', 'Only campus moderators can resolve incident reports.');
  }

  const data = (request.data || {}) as ResolveReportData;
  const { reportId, action } = data;
  const reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 300) : '';

  if (typeof reportId !== 'string' || !reportId.trim() || !VALID_ACTIONS.has(action)) {
    throw new HttpsError('invalid-argument', 'Invalid reportId or action.');
  }

  const db = admin.firestore();
  const reportRef = db.collection('reports').doc(reportId);
  const now = admin.firestore.FieldValue.serverTimestamp();

  let strikeDetails: {
    strikeNumber: number;
    timeoutUntil: string | null;
    isBanned: boolean;
  } | null = null;
  let bannedAuthorUid: string | null = null;

  await db.runTransaction(async (tx) => {
    const reportSnap = await tx.get(reportRef);
    if (!reportSnap.exists) {
      throw new HttpsError('not-found', 'Report not found.');
    }

    const reportData = reportSnap.data() || {};
    if (reportData.status && reportData.status !== 'pending') {
      throw new HttpsError('failed-precondition', 'Report has already been resolved.');
    }

    // Derive target strictly from the stored report document (never caller override)
    const targetPostId: string | null = reportData.postId || null;
    const targetCommentId: string | null = reportData.commentId || null;
    const campusId: string | null = reportData.campusId || null;

    let targetAuthorUid: string | null = null;
    if (targetPostId) {
      const authorSnap = await tx.get(db.collection('postAuthors').doc(targetPostId));
      targetAuthorUid = authorSnap.exists ? authorSnap.data()?.uid || null : null;
    } else if (targetCommentId) {
      const authorSnap = await tx.get(db.collection('commentAuthors').doc(targetCommentId));
      targetAuthorUid = authorSnap.exists ? authorSnap.data()?.uid || null : null;
    }

    let userSnap: FirebaseFirestore.DocumentSnapshot | null = null;
    if (action === 'strike' && targetAuthorUid) {
      userSnap = await tx.get(db.collection('users').doc(targetAuthorUid));
    }

    if (action === 'hide') {
      if (targetPostId) {
        tx.update(db.collection('posts').doc(targetPostId), {
          isHidden: true,
          hiddenAt: now,
          hiddenReason: reason || 'Moderator action',
        });
      }
      if (targetCommentId) {
        tx.update(db.collection('comments').doc(targetCommentId), {
          isHidden: true,
          hiddenAt: now,
          hiddenReason: reason || 'Moderator action',
        });
      }
    } else if (action === 'restore') {
      if (targetPostId) {
        tx.update(db.collection('posts').doc(targetPostId), {
          isHidden: false,
          restoredAt: now,
        });
      }
      if (targetCommentId) {
        tx.update(db.collection('comments').doc(targetCommentId), {
          isHidden: false,
          restoredAt: now,
        });
      }
    } else if (action === 'strike' && targetAuthorUid && userSnap) {
      if (targetPostId) {
        tx.update(db.collection('posts').doc(targetPostId), {
          isHidden: true,
          hiddenAt: now,
          hiddenReason: reason || 'Policy strike issued',
        });
      }
      if (targetCommentId) {
        tx.update(db.collection('comments').doc(targetCommentId), {
          isHidden: true,
          hiddenAt: now,
          hiddenReason: reason || 'Policy strike issued',
        });
      }

      const currentStrikes = (userSnap.data()?.strikeCount || 0) + 1;
      let timeoutUntil: Date | null = null;
      let isBanned = false;
      if (currentStrikes === 2) {
        timeoutUntil = new Date(Date.now() + 24 * 3600 * 1000);
      } else if (currentStrikes === 3) {
        timeoutUntil = new Date(Date.now() + 7 * 24 * 3600 * 1000);
      } else if (currentStrikes >= 4) {
        isBanned = true;
        bannedAuthorUid = targetAuthorUid;
      }

      const strikeRef = db.collection('users').doc(targetAuthorUid).collection('strikes').doc();
      tx.set(strikeRef, {
        id: strikeRef.id,
        reportId,
        postId: targetPostId,
        commentId: targetCommentId,
        reason: reason || 'Community rules violation',
        strikeNumber: currentStrikes,
        moderatorUid: uid,
        issuedAt: now,
      });

      const userUpdates: Record<string, unknown> = {
        strikeCount: currentStrikes,
        updatedAt: now,
      };
      if (timeoutUntil) {
        userUpdates.timeoutUntil = admin.firestore.Timestamp.fromDate(timeoutUntil);
      }
      if (isBanned) {
        userUpdates.isBanned = true;
      }
      tx.set(db.collection('users').doc(targetAuthorUid), userUpdates, { merge: true });

      strikeDetails = {
        strikeNumber: currentStrikes,
        timeoutUntil: timeoutUntil ? timeoutUntil.toISOString() : null,
        isBanned,
      };
    }

    tx.set(
      reportRef,
      {
        status: action === 'dismiss' ? 'dismissed' : 'resolved',
        resolvedAction: action,
        resolvedBy: uid,
        resolvedReason: reason || null,
        resolvedAt: now,
      },
      { merge: true }
    );

    const auditRef = db.collection('moderatorAuditLog').doc();
    tx.set(auditRef, {
      moderatorUid: uid,
      action,
      reportId,
      campusId,
      postId: targetPostId,
      commentId: targetCommentId,
      targetAuthorHash: targetAuthorUid ? hashIdentifierForAudit(targetAuthorUid) : null,
      reason: reason || null,
      timestamp: now,
    });
  });

  if (bannedAuthorUid) {
    await admin.auth().revokeRefreshTokens(bannedAuthorUid);
  }

  return { success: true, action, strikeDetails };
});
