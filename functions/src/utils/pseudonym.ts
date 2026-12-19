import * as crypto from 'crypto';
import { ADJECTIVES, ANIMALS } from '../constants';

const EMULATOR_DEV_SALT = 'anonu_local_emulator_salt_only';

function resolveSalt(secretSalt?: string): string {
  const configured = secretSalt || process.env.PSEUDONYM_SALT;
  if (configured && configured.trim().length > 0) {
    return configured;
  }
  const isLocalDev =
    process.env.FUNCTIONS_EMULATOR === 'true' || process.env.NODE_ENV === 'test';
  if (isLocalDev) {
    return EMULATOR_DEV_SALT;
  }
  throw new Error('PSEUDONYM_SALT must be configured outside local emulator/test environments.');
}

export function generatePostPseudonym(uid: string, postId: string, secretSalt?: string): string {
  const salt = resolveSalt(secretSalt);
  const hmac = crypto.createHmac('sha256', salt);
  hmac.update(`${uid}:${postId}`);
  const digest = hmac.digest();

  const adjIndex = digest.readUInt32BE(0) % ADJECTIVES.length;
  const animalIndex = digest.readUInt32BE(4) % ANIMALS.length;

  return `${ADJECTIVES[adjIndex]} ${ANIMALS[animalIndex]}`;
}

export function generatePermanentPseudonym(uid: string, secretSalt?: string): string {
  const salt = resolveSalt(secretSalt);
  const hmac = crypto.createHmac('sha256', salt);
  hmac.update(`user_permanent:${uid}`);
  const digest = hmac.digest();

  const adjIndex = digest.readUInt32BE(0) % ADJECTIVES.length;
  const animalIndex = digest.readUInt32BE(4) % ANIMALS.length;

  return `${ADJECTIVES[adjIndex]} ${ANIMALS[animalIndex]}`;
}

export function hashIdentifierForAudit(uid: string, secretSalt?: string): string {
  const salt = resolveSalt(secretSalt);
  return crypto.createHmac('sha256', salt).update(`audit:${uid}`).digest('hex').slice(0, 16);
}
