/** Standard-Leistungen, die jeder neue Mandant bekommt. „Extra Arbeit“ (Taste 9) wird rot markiert und später gesondert abgerechnet. */
export const DEFAULT_SERVICES = ['Finanzbuchhaltung', 'Lohnbuchhaltung', 'Jahresabschluss / Steuererklärung', 'Steuererklärung', 'Diverses'];
export const EXTRA_SERVICE = 'Extra Arbeit';

export const defaultServiceRows = (clientId: string) => [
  ...DEFAULT_SERVICES.map((name, sort) => ({ clientId, name, sort, extra: false })),
  { clientId, name: EXTRA_SERVICE, sort: 9, extra: true },
];
