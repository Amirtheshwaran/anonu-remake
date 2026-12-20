import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import * as fs from 'fs';
import * as path from 'path';

const JPEG = { contentType: 'image/jpeg' };

describe('AnonU Storage Security Rules', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'anonu-test-rules',
      storage: {
        rules: fs.readFileSync(path.resolve(__dirname, '../../storage.rules'), 'utf8'),
        host: '127.0.0.1',
        port: 9199,
      },
    });
  });

  afterAll(() => testEnv?.cleanup());
  beforeEach(() => testEnv.clearStorage());

  const ref = (uid: string, file: string, token = {}) =>
    testEnv.authenticatedContext(uid, { email_verified: true, ...token }).storage().ref(file);

  const put = (uid: string, file: string, metadata = JPEG, token = {}) =>
    ref(uid, file, token).put(new Uint8Array([1, 2, 3]), metadata).then();

  it('keeps staged uploads private to the uploader', async () => {
    await assertSucceeds(put('ana', 'uploads/ana/cat.jpg'));
    await assertSucceeds(ref('ana', 'uploads/ana/cat.jpg').getMetadata());
    await assertFails(ref('ben', 'uploads/ana/cat.jpg').getMetadata());
    await assertFails(put('ben', 'uploads/ana/dog.jpg'));
  });

  it('only accepts images from verified accounts', async () => {
    await assertFails(put('ana', 'uploads/ana/page.html', { contentType: 'text/html' }));
    await assertFails(put('ana', 'uploads/ana/cat.jpg', JPEG, { email_verified: false }));
  });

  it('lets only the server write published post images', async () => {
    await assertFails(put('ana', 'postImages/post_1/0.jpg'));
  });
});
