import { Info } from 'lucide-react';

export const NO_BINDING_TEXT = 'Arbeitsvertrag ohne Zeitbindung (z. B. Provision): Die Zeiten werden erfasst, es gibt aber kein Soll und keine Überstunden.';

/** Info-Symbol: erklärt, warum für diese Person keine Überstunden gezeigt werden */
export const NoBindingIcon = () => <span className="nb-icon" role="img" aria-label={NO_BINDING_TEXT} title={NO_BINDING_TEXT} tabIndex={0}><Info size={14} /></span>;

/** Etikett „ohne Zeitbindung“ (Teamübersicht, Mitarbeiterseite) */
export const NoBindingTag = () => <span className="badge nb-tag" title={NO_BINDING_TEXT}><Info size={12} /> ohne Zeitbindung</span>;

/** Ausgegrauter Platzhalter anstelle von Überstunden-Werten */
export const GreyedValue = ({ text = '–' }: { text?: string }) => <span className="nb-val">{text} <NoBindingIcon /></span>;
