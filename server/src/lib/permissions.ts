import type { Role } from './auth.js';

/** Rechte, die zusätzlich zur Rolle einzeln vergeben werden können. Die Rolle „chef“ (Teamleitung) hat standardmäßig alle, einzelne lassen sich aber abschalten. */
export const PERMISSIONS = [
  { key: 'boards', label: 'Aufgaben-Boards', description: 'Darf die Aufgaben-Seite nutzen, eigene Boards anlegen und an Boards mitarbeiten, auf die er Zugriff hat.' },
  { key: 'invoices', label: 'Rechnungen', description: 'Darf die Rechnungs-Seite nutzen: Kunden und Leistungen verwalten, Rechnungen anlegen, abschließen und als PDF laden.' },
] as const;
export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

/** Wirksame Rechte einer Person: nur bekannte Schlüssel. Teamleitung ohne gespeicherte Auswahl = alle; sobald eine Auswahl gespeichert ist, gilt sie auch für die Teamleitung */
export function effectivePermissions(role: Role, granted: string[] | null | undefined): string[] {
  if (role === 'chef' && granted == null) return [...PERMISSION_KEYS];
  return (granted ?? []).filter((k) => PERMISSION_KEYS.includes(k));
}
