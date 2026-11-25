import type { Role } from './auth.js';

/** Rechte, die zusätzlich zur Rolle einzeln vergeben werden können. Die Rolle „chef“ (Teamleitung) hat alle. */
export const PERMISSIONS = [
  { key: 'boards', label: 'Aufgaben-Boards', description: 'Darf die Aufgaben-Seite nutzen, eigene Boards anlegen und an Boards mitarbeiten, auf die er Zugriff hat.' },
] as const;
export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

/** Wirksame Rechte einer Person: Teamleitung = alle, sonst die einzeln vergebenen (nur bekannte Schlüssel) */
export function effectivePermissions(role: Role, granted: string[] | null | undefined): string[] {
  if (role === 'chef') return [...PERMISSION_KEYS];
  return (granted ?? []).filter((k) => PERMISSION_KEYS.includes(k));
}
