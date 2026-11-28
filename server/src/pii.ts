import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { one, query } from './db.js';

/**
 * Personal data (e-mail, birth date) is stored encrypted (AES-256-GCM) when DATA_KEY is set.
 * The key lives only in the server's environment, never in the database or its backups,
 * so a stolen database or backup does not reveal the data.
 * E-mails are looked up through a keyed hash (email_hash), so login and "no duplicate e-mail" still work.
 */
const PREFIX = 'enc1:';
const raw = (process.env.DATA_KEY ?? '').trim();
const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : null;
if (raw && !key) throw new Error('DATA_KEY inválida: use 64 caracteres hexadecimais (openssl rand -hex 32).');

export const piiEncryptionOn = !!key;
const hashKey = createHmac('sha256', key ?? config.jwtSecret).update('voka-email-index').digest();

export const isEncrypted = (s: string | null | undefined) => !!s && s.startsWith(PREFIX);

export function encryptField(plain: string | null): string | null {
  if (plain === null || plain === undefined || !key) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function decryptField(stored: string | null): string | null {
  if (!stored || !stored.startsWith(PREFIX)) return stored;
  if (!key) throw new Error('Dados protegidos, mas a DATA_KEY não está configurada.');
  const b = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** Keyed hash used to find an account by e-mail without storing the e-mail in the clear. */
export const emailHash = (email: string) => createHmac('sha256', hashKey).update(email.trim().toLowerCase()).digest('hex');

/** Column values for a birth date ('YYYY-MM-DD'): encrypted when the key is on, plain otherwise. */
export function birthdateColumns(bd: string): { birthdate: string | null; birthdate_enc: string | null } {
  return key ? { birthdate: null, birthdate_enc: encryptField(bd) } : { birthdate: bd, birthdate_enc: null };
}

/** Birth date as 'YYYY-MM-DD' (or the plain date from older rows), or null. */
export function readBirthdate(row: { birthdate?: Date | string | null; birthdate_enc?: string | null }): string | Date | null {
  if (row.birthdate_enc) return decryptField(row.birthdate_enc);
  return row.birthdate ?? null;
}

/** Runs at start: encrypts existing rows when the key is on, and refreshes e-mail hashes. */
export async function protectExistingData() {
  const present = await one<{ n: number }>("SELECT count(*)::int AS n FROM users WHERE email LIKE 'enc1:%' OR pending_email LIKE 'enc1:%' OR birthdate_enc IS NOT NULL");
  if ((present?.n ?? 0) > 0 && !key) {
    throw new Error('Há dados protegidos no banco, mas a DATA_KEY não está configurada. Coloque a mesma DATA_KEY de antes no deploy/.env.');
  }
  const rows = await query<{ id: string; email: string | null; pending_email: string | null; email_hash: string | null; birthdate: Date | null; birthdate_enc: string | null }>(
    'SELECT id, email, pending_email, email_hash, birthdate, birthdate_enc FROM users');
  let changed = 0;
  for (const r of rows) {
    const plainEmail = decryptField(r.email);
    const h = plainEmail ? emailHash(plainEmail) : null;
    const email = key && plainEmail && !isEncrypted(r.email) ? encryptField(plainEmail) : r.email;
    const pending = key && r.pending_email && !isEncrypted(r.pending_email) ? encryptField(r.pending_email) : r.pending_email;
    let bd = r.birthdate, bdEnc = r.birthdate_enc;
    if (key && r.birthdate) {
      const d = r.birthdate;
      const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      bdEnc = encryptField(s); bd = null;
    }
    if (h !== r.email_hash || email !== r.email || pending !== r.pending_email || bd !== r.birthdate || bdEnc !== r.birthdate_enc) {
      await query('UPDATE users SET email = $2, pending_email = $3, email_hash = $4, birthdate = $5, birthdate_enc = $6 WHERE id = $1', [r.id, email, pending, h, bd, bdEnc]);
      changed++;
    }
  }
  if (changed) console.log(`[Voka] Dados pessoais protegidos/atualizados em ${changed} conta(s).`);
}
