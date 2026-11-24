import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from './http.js';

/**
 * Verschlüsselt Zugangsdaten für die Datenbank (AES-256-GCM, Schlüssel aus SECRETS_KEY).
 * In Produktion ist SECRETS_KEY Pflicht; lokal gibt es einen unsicheren Entwicklungs-Schlüssel.
 */
function key(): Buffer {
  if (!config.secretsKey && config.isProd)
    throw new HttpError(500, 'SECRETS_KEY ist nicht gesetzt – Zugangsdaten können nicht sicher gespeichert werden. Bitte als Umgebungsvariable setzen (langer zufälliger Text).');
  return scryptSync(config.secretsKey || 'nur-fuer-die-entwicklung-unsicher', 'steuer-pause-zeit', 32);
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')}`;
}

export function decryptSecret(blob: string): string {
  if (!blob.startsWith('v1:')) throw new Error('Unbekanntes Format');
  const raw = Buffer.from(blob.slice(3), 'base64');
  const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}
