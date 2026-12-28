import { z } from 'zod';

/**
 * Maschinenlesbare Fehlercodes: Jede Fehlerantwort hat `{ error: "Text", code: "…" }`.
 * Apps zeigen `error` an und können anhand von `code` gezielt reagieren (ohne Texte zu vergleichen).
 */
export type ErrorCode =
  | 'validation' | 'upstream' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'unprocessable' | 'period_locked' | 'rate_limited' | 'internal' | 'bad_request'
  | 'invalid_credentials' | 'too_many_attempts' | 'wrong_password'
  | 'time_overlap' | 'break_required' | 'invalid_break' | 'client_archived' | 'allocation_mismatch'
  | 'absence_overlap' | 'insufficient_vacation' | 'no_workdays' | 'reason_required' | 'year_boundary' | 'already_decided' | 'already_cancelled' | 'cancel_forbidden' | 'sick_note_inactive'
  | 'invalid_token' | 'after_contract_end' | 'empty_sync' | 'email_taken' | 'name_taken' | 'self_demotion' | 'last_schedule' | 'm365_incomplete' | 'customer_incomplete' | 'password_change_required' | 'invalid_file' | 'passphrase_required' | 'wrong_passphrase' | 'datev_error' | 'datev_incomplete';

/** Standardcode je HTTP-Status, wenn keiner angegeben ist */
export const defaultCode = (status: number): ErrorCode =>
  ({ 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'unprocessable', 423: 'period_locked', 429: 'rate_limited' } as Record<number, ErrorCode>)[status] ?? 'internal';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: ErrorCode = defaultCode(status),
  ) {
    super(message);
  }
}

export const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum im Format JJJJ-MM-TT erwartet')
  .refine((s) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }, 'Das Datum existiert nicht');
export const uuid = z.string().uuid();

/** Boolean aus Query-String ("true"/"false"); z.coerce.boolean() würde "false" zu true machen */
export const queryBool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
