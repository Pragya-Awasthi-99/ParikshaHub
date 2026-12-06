import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { isAuthorizedTestControl, type TestControlConfig } from './clock';

export const SESSION_COOKIE_NAME = 'parikshahub_session';

export type AuthRole = 'CANDIDATE' | 'CONTROLLER' | 'SCANNING_OPERATOR' | 'EVALUATOR';

export interface AuthClaims {
  sub: string;
  email: string;
  role: AuthRole;
  fullName: string;
  candidateId?: string;
  iat: number;
  exp: number;
}

export type ResolvedAuth =
  | { authenticated: true; via: 'jwt'; claims: AuthClaims }
  | { authenticated: true; via: 'test-control' }
  | { authenticated: false };

function toBase64Url(buf: Buffer | string): string {
  const b = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf;
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(val: string): Buffer {
  const padLen = (4 - (val.length % 4)) % 4;
  const b64 = val.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(b64, 'base64');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = scryptSync(password, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signAuthToken(
  payload: Omit<AuthClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds = 60 * 60 * 24,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: AuthClaims = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const headerB64 = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = toBase64Url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest();
  return `${headerB64}.${payloadB64}.${toBase64Url(sig)}`;
}

export function verifyAuthToken(token: string, secret: string): AuthClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const expectedSig = toBase64Url(
    createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest(),
  );
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const claims = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as AuthClaims;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.sub || !claims.role || typeof claims.exp !== 'number' || claims.exp <= nowSec) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export function extractAuthTokenFromRequest(req: Request): string | null {
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.header('cookie'));
  return cookies[SESSION_COOKIE_NAME] ?? null;
}

export function resolveRequestAuth(
  req: Request,
  jwtSecret: string,
  testControls?: TestControlConfig,
): ResolvedAuth {
  const token = extractAuthTokenFromRequest(req);
  if (token) {
    const claims = verifyAuthToken(token, jwtSecret);
    if (claims) {
      return { authenticated: true, via: 'jwt', claims };
    }
  }
  if (testControls) {
    const tc = isAuthorizedTestControl(req.header('x-test-control-token'), testControls);
    if (tc.allowed) {
      return { authenticated: true, via: 'test-control' };
    }
  }
  return { authenticated: false };
}

export function requireAuthRoles(
  allowedRoles: AuthRole[],
  jwtSecret: string,
  testControls?: TestControlConfig,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = resolveRequestAuth(req, jwtSecret, testControls);
    if (!auth.authenticated) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    if (auth.via === 'jwt' && !allowedRoles.includes(auth.claims.role)) {
      res.status(403).json({ error: 'Forbidden: insufficient permissions for this portal action' });
      return;
    }
    next();
  };
}

export function assertJwtCandidateAccess(
  req: Request,
  res: Response,
  expectedCandidateId: string,
  jwtSecret: string,
  testControls: TestControlConfig,
  options?: { allowController?: boolean; resourceLabel?: string },
): boolean {
  const label = options?.resourceLabel ?? 'candidate resource';
  const auth = resolveRequestAuth(req, jwtSecret, testControls);
  if (!auth.authenticated) {
    res.status(401).json({ error: `Authentication required to access ${label}` });
    return false;
  }
  if (auth.via === 'test-control') return true;
  if (options?.allowController && auth.claims.role === 'CONTROLLER') return true;
  if (auth.claims.role !== 'CANDIDATE' || auth.claims.candidateId !== expectedCandidateId) {
    res.status(403).json({ error: `Forbidden: cannot access another candidate's ${label}` });
    return false;
  }
  return true;
}
