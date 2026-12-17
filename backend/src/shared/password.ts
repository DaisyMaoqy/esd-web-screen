import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(nodeScrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
const KEYLEN = 64;

/** scrypt + 随机盐，使用 Node 内置 crypto，不引入额外依赖、不存明文口令 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const dk = await scrypt(password, salt, KEYLEN);
  return `scrypt$${salt}$${dk.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, salt, hex] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hex) return false;
  try {
    const dk = await scrypt(password, salt, KEYLEN);
    const expected = Buffer.from(hex, 'hex');
    return expected.length === dk.length && timingSafeEqual(dk, expected);
  } catch { return false; }
}
