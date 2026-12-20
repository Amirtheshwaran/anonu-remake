import { randomUUID } from 'crypto';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import { MAX_IMAGES } from '../constants';

const STAGED_NAME = /^[A-Za-z0-9_-]{1,80}\.(jpg|png|webp)$/;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Publishes a post's images from the author's staging folder.
 *
 * Clients upload to uploads/{uid}/, a path that names the author. The bytes are
 * rewritten to postImages/{postId}/{index} with fresh metadata, so nothing on
 * the public post points back to the uploader. Clients send file names rather
 * than URLs, which also stops a post from embedding a third-party tracking image.
 */
export async function publishStagedImages(
  uid: string,
  postId: string,
  names: unknown
): Promise<string[]> {
  if (names === undefined || names === null) return [];
  if (!Array.isArray(names) || names.length > MAX_IMAGES) {
    throw new HttpsError('invalid-argument', `Attach at most ${MAX_IMAGES} images.`);
  }
  if (!names.every((name) => typeof name === 'string' && STAGED_NAME.test(name))) {
    throw new HttpsError('invalid-argument', 'Invalid image name.');
  }

  const bucket = admin.storage().bucket();
  const staged = names.map((name) => bucket.file(`uploads/${uid}/${name}`));
  const urls: string[] = [];

  try {
    for (const [index, source] of staged.entries()) {
      const [exists] = await source.exists();
      if (!exists) {
        throw new HttpsError('not-found', 'An attached image is missing. Attach it again.');
      }

      const [meta] = await source.getMetadata();
      const extension = EXTENSIONS[meta.contentType || ''];
      if (!extension || Number(meta.size) > MAX_IMAGE_BYTES) {
        throw new HttpsError('invalid-argument', 'Images must be JPEG, PNG or WebP under 5 MB.');
      }

      const [bytes] = await source.download();
      const path = `postImages/${postId}/${index}.${extension}`;
      const token = randomUUID();
      await bucket.file(path).save(bytes, {
        resumable: false,
        contentType: meta.contentType,
        metadata: { metadata: { firebaseStorageDownloadTokens: token } },
      });
      urls.push(downloadUrl(bucket.name, path, token));
    }
  } catch (err) {
    await deletePostImages(postId);
    throw err;
  }

  await Promise.allSettled(staged.map((file) => file.delete()));
  return urls;
}

function downloadUrl(bucketName: string, path: string, token: string): string {
  const host = process.env.STORAGE_EMULATOR_HOST || 'https://firebasestorage.googleapis.com';
  return `${host}/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

export async function deletePostImages(postId: string): Promise<void> {
  await admin.storage().bucket().deleteFiles({ prefix: `postImages/${postId}/` });
}
