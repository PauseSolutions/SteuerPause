import type { Role } from './auth.js';

/** Rechte, die zusätzlich zur Rolle einzeln vergeben werden können. Die Rolle „chef“ (Teamleitung) hat standardmäßig alle, einzelne lassen sich aber abschalten. */
export const PERMISSIONS = [
  { key: 'boards', label: 'Aufgaben-Boards', description: 'Darf die Aufgaben-Seite nutzen, eigene Boards anlegen und an Boards mitarbeiten, auf die er Zugriff hat.' },
  { key: 'invoices', label: 'Rechnungen: erstellen', description: 'Darf die Rechnungs-Seite nutzen: Kunden und Leistungen verwalten, Rechnungsentwürfe anlegen, bearbeiten und zur Freigabe abgeben.' },
  { key: 'invoices_approve', label: 'Rechnungen: freigeben', description: 'Darf abgegebene Rechnungen prüfen, mit Kommentar zurückgeben oder freigeben (Rechnungsnummer wird vergeben) und Rechnungen stornieren. Schließt „erstellen“ ein.' },
  { key: 'invoices_send', label: 'Rechnungen: versenden', description: 'Darf freigegebene Rechnungen per E-Mail an Kunden senden, als versendet markieren und Zahlungseingänge buchen. Schließt „erstellen“ ein.' },
] as const;
export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

/** Wirksame Rechte einer Person: nur bekannte Schlüssel. Teamleitung ohne gespeicherte Auswahl = alle; sobald eine Auswahl gespeichert ist, gilt sie auch für die Teamleitung */
export function effectivePermissions(role: Role, granted: string[] | null | undefined): string[] {
  if (role === 'chef' && granted == null) return [...PERMISSION_KEYS];
  const own = (granted ?? []).filter((k) => PERMISSION_KEYS.includes(k));
  // „freigeben“ und „versenden“ schließen das Rechnungsrecht ein
  if ((own.includes('invoices_approve') || own.includes('invoices_send')) && !own.includes('invoices')) own.push('invoices');
  return own;
}
