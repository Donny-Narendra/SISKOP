import type { JwtPayload, UserRole } from './types';

export const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_HASH_BITS = 256;
const HASH_PREFIX = 'pbkdf2_sha256';

export const SESSION_COOKIE_NAME = 'siskop_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const SESSION_REPLACED_CODE = 'SESSION_REPLACED';
export const SESSION_REPLACED_MESSAGE =
  'Sesi Anda telah digantikan oleh login baru di perangkat lain.';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(base64Url: string): Uint8Array | null {
  try {
    const padded = base64Url
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBuffer = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    PBKDF2_HASH_BITS
  );

  return new Uint8Array(derivedBuffer);
}

/**
 * Hash password using Edge-Native Web Crypto PBKDF2-SHA256 (100,000 iterations).
 * Stored format: pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `${HASH_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/**
 * Verify password against stored PBKDF2-SHA256 hash using constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4) {
    return false;
  }

  const [prefix, iterationsStr, saltHex, hashHex] = parts;
  if (prefix !== HASH_PREFIX) {
    return false;
  }

  const iterations = Number.parseInt(iterationsStr, 10);
  if (!Number.isInteger(iterations) || iterations <= 0 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }

  const salt = hexToBytes(saltHex);
  const expectedHash = hexToBytes(hashHex);
  if (!salt || !expectedHash) {
    return false;
  }

  const actualHash = await derivePbkdf2Bits(password, salt, iterations);
  return timingSafeEqual(actualHash, expectedHash);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Sign a JWT using HMAC-SHA256 (HS256) via Web Crypto API.
 */
export async function signJwt(
  payload: { sub: string; email: string; role: UserRole; sid: string },
  secret: string,
  expiresInSeconds = SESSION_TTL_SECONDS
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtPayload = {
    sub: payload.sub,
    email: payload.email,
    role: payload.role,
    sid: payload.sid,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const headerPart = bytesToBase64Url(
    textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  );
  const payloadPart = bytesToBase64Url(textEncoder.encode(JSON.stringify(fullPayload)));
  const signingInput = `${headerPart}.${payloadPart}`;

  const key = await importHmacKey(secret);
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  const signaturePart = bytesToBase64Url(new Uint8Array(signatureBuffer));

  return `${signingInput}.${signaturePart}`;
}

/**
 * Verify an HS256 JWT signature and expiration. Returns payload if valid, null otherwise.
 */
export async function verifyJwt(token: string, secret: string): Promise<JwtPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const [headerPart, payloadPart, signaturePart] = parts;
  const headerBytes = base64UrlToBytes(headerPart);
  const payloadBytes = base64UrlToBytes(payloadPart);
  const signatureBytes = base64UrlToBytes(signaturePart);

  if (!headerBytes || !payloadBytes || !signatureBytes) {
    return null;
  }

  try {
    const header = JSON.parse(textDecoder.decode(headerBytes)) as { alg?: string; typ?: string };
    if (header.alg !== 'HS256') {
      return null;
    }

    const key = await importHmacKey(secret);
    const expectedSigBuffer = await crypto.subtle.sign(
      'HMAC',
      key,
      textEncoder.encode(`${headerPart}.${payloadPart}`)
    );
    const expectedSigBytes = new Uint8Array(expectedSigBuffer);

    if (!timingSafeEqual(signatureBytes, expectedSigBytes)) {
      return null;
    }

    const payload = JSON.parse(textDecoder.decode(payloadBytes)) as Partial<JwtPayload>;
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      (payload.role !== 'admin' && payload.role !== 'operator') ||
      typeof payload.sid !== 'string' ||
      payload.sid.trim().length === 0 ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);
    if (payload.exp <= now) {
      return null;
    }

    return payload as JwtPayload;
  } catch {
    return null;
  }
}

export function getSessionTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) {
    return null;
  }

  const cookies = cookieHeader.split(';');
  for (const rawCookie of cookies) {
    const eqIndex = rawCookie.indexOf('=');
    if (eqIndex === -1) continue;
    const name = rawCookie.slice(0, eqIndex).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = rawCookie.slice(eqIndex + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }

  return null;
}

function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildSessionCookie(
  token: string,
  request: Request,
  maxAgeSeconds = SESSION_TTL_SECONDS
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(request: Request): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: HeadersInit
): Response {
  const headers = new Headers(extraHeaders);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export async function loadUserRestrictions(db: D1Database, userId: string): Promise<string[]> {
  const result = await db
    .prepare(
      'SELECT feature_key FROM user_restrictions WHERE user_id = ? AND is_allowed = 0 ORDER BY feature_key ASC'
    )
    .bind(userId)
    .all<{ feature_key: string }>();

  return (result.results ?? []).map((row) => row.feature_key);
}
