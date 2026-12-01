import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const rawDataDir = process.env.STUDIO_DATA_DIR || './data';
export const DATA_DIR = path.resolve(process.cwd(), rawDataDir);
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const GENERATED_DIR = path.join(DATA_DIR, 'generated');
export const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
export const TEMP_DIR = path.join(DATA_DIR, 'temp');
export const DB_PATH = path.join(DATA_DIR, 'studio.db');

for (const dir of [DATA_DIR, UPLOADS_DIR, GENERATED_DIR, EXPORTS_DIR, TEMP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// Ephemeral-safe HMAC key with process.env override (never hardcoded credentials)
export const SESSION_SIGNING_SECRET =
  process.env.STUDIO_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export function resolveSafePath(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error('Invalid file path outside permitted storage directory.');
  }
  return resolvedTarget;
}

export function signOwnerToken(ownerId: string): string {
  const mac = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(ownerId)
    .digest('hex');
  return `${ownerId}.${mac}`;
}

export function verifyOwnerToken(token: string | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [ownerId, sig] = parts;
  if (!ownerId || !/^[a-zA-Z0-9_-]{8,64}$/.test(ownerId)) return null;
  const expected = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(ownerId)
    .digest('hex');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  return ownerId;
}

export function findSystemFontPath(): string | null {
  const candidates = [
    '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
