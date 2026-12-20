import * as admin from 'firebase-admin';

process.env.PSEUDONYM_SALT = 'test-salt';

if (!admin.apps.length) {
  admin.initializeApp({ projectId: 'demo-anonu', storageBucket: 'demo-anonu.appspot.com' });
}

export const db = admin.firestore();
export const bucket = admin.storage().bucket();

/** Auth context for a verified student, as onCall would receive it. */
export function student(uid: string, token: Record<string, unknown> = {}) {
  return { uid, token: { uid, email: `${uid}@charlotte.edu`, email_verified: true, ...token } };
}

/** Runs a callable the way the SDK does, without an HTTP round trip. */
export function call(fn: any, auth: ReturnType<typeof student> | undefined, data: unknown = {}) {
  return fn.run({ auth, data, rawRequest: {}, acceptsStreaming: false });
}

export async function addStudent(uid: string, fields: Record<string, unknown> = {}) {
  await db.collection('users').doc(uid).set({ campusId: 'uncc', rulesAcceptedAt: new Date(), ...fields });
  await db.collection('profiles').doc(uid).set({ displayName: `Real ${uid}` });
}

export async function stageImage(uid: string, name: string) {
  await bucket.file(`uploads/${uid}/${name}`).save(Buffer.from('fake-jpeg'), {
    resumable: false,
    contentType: 'image/jpeg',
  });
}

export async function exists(path: string): Promise<boolean> {
  return (await db.doc(path).get()).exists;
}

export async function reset() {
  const collections = await db.listCollections();
  await Promise.all(collections.map((collection) => db.recursiveDelete(collection)));
  await bucket.deleteFiles();
}
