import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { controller as c, legalUpdated, operator as o } from '../legal';
import { Logo } from '../Logo';

/** Eigenständiges Layout – ohne Anmeldung erreichbar (Impressum und Datenschutz müssen immer zugänglich sein) */
function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="legal-page">
      <header className="legal-top">
        <Link to="/" aria-label="Zur Anwendung"><Logo /></Link>
        <nav aria-label="Rechtliches">
          <Link to="/impressum">Impressum</Link>
          <Link to="/datenschutz">Datenschutz</Link>
          <Link to="/" className="legal-back">Zur Anwendung</Link>
        </nav>
      </header>
      <main className="legal">
        <h1>{title}</h1>
        {children}
        <p className="muted small">Stand: {legalUpdated}</p>
      </main>
    </div>
  );
}

const Contact = () => (
  <address>
    <strong>{o.name}</strong>, {o.person}<br />
    {o.street}, {o.city}, {o.country}<br />
    Telefon: <a href={`tel:${o.phoneHref}`}>{o.phone}</a> · E-Mail: <a href={`mailto:${o.email}`}>{o.email}</a>
  </address>
);

export function ImpressumPage() {
  return (
    <LegalLayout title="Impressum">
      <p>Interne Anwendung der <strong>{c.name}</strong> für ihre Beschäftigten.</p>

      <h2>Technischer Betrieb und Kontakt</h2>
      <Contact />
    </LegalLayout>
  );
}

export function DatenschutzPage() {
  return (
    <LegalLayout title="Datenschutzhinweise">
      <h2>Verantwortlicher</h2>
      <p>
        <strong>{c.name}</strong><br />
        Ansprechpartner für Datenschutzfragen: {o.person}, {o.street}, {o.city} ·{' '}
        <a href={`mailto:${o.email}`}>{o.email}</a> · <a href={`tel:${o.phoneHref}`}>{o.phone}</a>
      </p>

      <h2>Welche Daten und wofür</h2>
      <p>
        Die Anwendung dient der Arbeitszeit-, Urlaubs- und Abwesenheitsverwaltung. Verarbeitet werden <strong>Stammdaten</strong> (Name, E-Mail, Rolle,
        Bundesland, Eintrittsdatum, Sollzeit, Urlaubsanspruch), <strong>Arbeitszeiten</strong> (Beginn, Ende, Pausen, je Eintrag Mandant und Leistung, mit Änderungsprotokoll)
        und <strong>Abwesenheiten</strong> (Urlaub, Krankmeldung ohne Diagnose, Sonstiges; bei längerer Krankheit der Vermerk, ob die ärztliche Bescheinigung vorliegt).
      </p>
      <p>
        Rechtsgrundlagen: Art. 6 Abs. 1 lit. b DSGVO i. V. m. § 26 BDSG (Durchführung des Beschäftigungsverhältnisses), Art. 6 Abs. 1 lit. c DSGVO
        (gesetzliche Pflichten, z. B. Arbeitszeitgesetz, Bundesurlaubsgesetz) und für Angaben zur Arbeitsunfähigkeit Art. 9 Abs. 2 lit. b DSGVO i. V. m. § 26 Abs. 3 BDSG.
      </p>

      <h2>Wer die Daten sieht</h2>
      <ul>
        <li>Beschäftigte sehen ihre eigenen Daten.</li>
        <li>Kolleginnen und Kollegen sehen im Teamkalender Urlaub mit Name und Zeitraum; Krankheit und sonstige Abwesenheiten erscheinen nur als „abwesend“, ohne Grund.</li>
        <li>Die Teamleitung sieht die Daten der Beschäftigten, soweit sie diese für ihre Aufgaben benötigt (Zeiterfassung, Abwesenheiten, Genehmigungen).</li>
        <li>Den technischen Betrieb übernimmt {o.name}. Eine Weitergabe zu Werbe- oder Analysezwecken findet nicht statt.</li>
        <li>Optional werden genehmigte Abwesenheiten (ohne Begründung; Krankheit nur als „abwesend“) in einen gemeinsamen Office-365-Kalender eingetragen.</li>
      </ul>

      <h2>Cookies und Speicherdauer</h2>
      <p>
        Es wird nur ein technisch notwendiges Sitzungs-Cookie verwendet (§ 25 Abs. 2 Nr. 2 TDDDG); es gibt kein Tracking und keine Drittanbieter-Inhalte.
        Die Daten werden für die Dauer des Beschäftigungsverhältnisses und danach nur so lange gespeichert, wie gesetzliche Aufbewahrungsfristen
        bestehen (z. B. Arbeitszeitnachweise mindestens zwei Jahre, § 16 Abs. 2 ArbZG).
      </p>

      <h2>Ihre Rechte</h2>
      <p>
        Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung, Datenübertragbarkeit und Widerspruch (Art. 15–21 DSGVO).
        Wenden Sie sich dazu an die oben genannten Kontaktdaten. Sie können sich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren, z. B. bei der
        Berliner Beauftragten für Datenschutz und Informationsfreiheit.
      </p>
    </LegalLayout>
  );
}

/** Kleine Link-Zeile (Anmeldeseite und Menü) */
export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <div className={`legal-links ${className}`}>
      <Link to="/impressum">Impressum</Link>
      <span aria-hidden="true">·</span>
      <Link to="/datenschutz">Datenschutz</Link>
    </div>
  );
}
