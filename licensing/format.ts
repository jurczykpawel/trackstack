import { createPublicKey, verify } from 'node:crypto';
import { PRODUCT } from './seller.ts';
/** A license belongs to a person; a `domain` the shop may write into it limits nothing. */
export interface Claims {
  v: 1; kid: string; product: string; email: string; order: string;
  tier: string; iat: number; exp: number | null;
}
export interface JwksKey { kid: string; alg: string; pem: string }
export const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096;
/** A token of this product with a number of domains as its tier. */
export function parseClaims(token: string): Claims | null {
  try {
    if (token.length > 16384 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
    const c = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
    if (!c || c.v !== 1 || !['kid', 'product', 'email', 'order', 'tier'].every(k => text(c[k])) || !/^[1-9]\d*$/.test(c.tier) ||
      c.product !== PRODUCT && !c.product.startsWith(PRODUCT + '-') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) ||
      !Number.isSafeInteger(c.iat) || c.iat < 0 || c.exp !== null && (!Number.isSafeInteger(c.exp) || c.exp < 0)) return null;
    return c;
  } catch { return null; }
}
export function validKey(value: unknown): value is JwksKey {
  try {
    const k = value as JwksKey;
    if (!k || !text(k.kid) || k.alg !== 'ES256' || !text(k.pem)) return false;
    const key = createPublicKey(k.pem);
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch { return false; }
}
/** The signature and the start of validity; the end is the caller's to judge. */
export function verifyLicense(token: string, keys: JwksKey[], now: number): boolean {
  try {
    const c = parseClaims(token); const key = keys.find(k => k.kid === c?.kid);
    if (!c || !key || !validKey(key) || c.iat > now / 1000) return false;
    const [payload, signature] = token.split('.');
    const bytes = Buffer.from(signature, 'base64url');
    // The decoder drops what does not make a whole byte, so only the exact writing of the signature counts.
    return bytes.toString('base64url') === signature && verify('sha256', Buffer.from(payload), { key: key.pem, dsaEncoding: 'der' }, bytes);
  } catch { return false; }
}
