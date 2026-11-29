import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TokenPayload {
  sub: string;
  room: string;
  name: string;
  iat: number;
  exp: number;
}

const PREFIX = 'v1';

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function hmac(payloadB64: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function signToken(
  payload: Omit<TokenPayload, 'iat' | 'exp'> & { iat?: number; exp?: number },
  secret: string,
  ttlHours = 24,
  now = Date.now(),
): string {
  const iat = payload.iat ?? Math.floor(now / 1000);
  const exp = payload.exp ?? iat + ttlHours * 3600;
  const body: TokenPayload = {
    sub: payload.sub,
    room: payload.room,
    name: payload.name,
    iat,
    exp,
  };
  const encoded = b64url(JSON.stringify(body));
  return `${PREFIX}.${encoded}.${hmac(encoded, secret)}`;
}

export function verifyToken(
  token: string | undefined | null,
  secret: string,
  now = Date.now(),
): TokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [prefix, encoded, signature] = parts;
  if (prefix !== PREFIX || !encoded || !signature) return null;

  const expected = hmac(encoded, secret);
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length) return null;
  if (!timingSafeEqual(given, wanted)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<TokenPayload>;
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.room !== 'string' ||
      typeof payload.name !== 'string' ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    if (payload.exp * 1000 <= now) return null;
    return payload as TokenPayload;
  } catch {
    return null;
  }
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
