// Random ids, codes and tokens (§22.3 codes, §22.4 tokens: 128-bit random, stored hashed).
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { NET } from '@fallpoint/shared/data/net';

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** 128-bit random token (reconnect tokens, session keys). */
export const newToken = (): string => randomBytes(16).toString('base64url');

/** Short random id for matches and lobbies. */
export const newId = (prefix: string): string => `${prefix}_${randomBytes(9).toString('base64url')}`;

/** A 6-character code from the unambiguous alphabet (lobby codes, handoff codes). */
export function newCode(): string {
  let s = '';
  for (let i = 0; i < NET.codeLength; i++) s += NET.codeAlphabet[randomInt(NET.codeAlphabet.length)];
  return s;
}

/** Normalize user-typed codes: upper case, no spaces or dashes; null if it can't be one. */
export function normalizeCode(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.toUpperCase().replace(/[\s-]/g, '');
  if (s.length !== NET.codeLength) return null;
  for (const ch of s) if (!NET.codeAlphabet.includes(ch)) return null;
  return s;
}

/** A random 31-bit match seed. */
export const newSeed = (): number => randomInt(1, 0x7fffffff);
