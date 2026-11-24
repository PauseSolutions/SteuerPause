import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { legalUpdated, operator as o } from '../legal';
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

const Address = () => (
  <address>
    <strong>{o.name}</strong><br />
    {o.person}<br />
    {o.street}<br />
    {o.city}<br />
    {o.country}
  </address>
);

export function ImpressumPage() {
  return (
    <LegalLayout title="Impressum">
      <h2>Angaben gemäß § 5 DDG</h2>
      <Address />

      <h2>Kontakt</h2>
      <p>
        Telefon: <a href={`tel:${o.phoneHref}`}>{o.phone}</a><br />
        E-Mail: <a href={`mailto:${o.email}`}>{o.email}</a>
      </p>

      <h2>Verantwortlich für den Inhalt (§ 18 Abs. 2 MStV)</h2>
      <p>{o.person}, {o.street}, {o.city}, {o.country}</p>
    </LegalLayout>
  );
}

export function DatenschutzPage() {
  return (
    <LegalLayout title="Datenschutzerklärung">
      <p>
        Diese Datenschutzerklärung informiert darüber, wie in der Anwendung „Steuer-Pause Zeit“ (Zeiterfassung und Abwesenheitsverwaltung)
        personenbezogene Daten verarbeitet werden.
      </p>

      <h2>1. Verantwortlicher</h2>
      <Address />
      <p>
        Telefon: <a href={`tel:${o.phoneHref}`}>{o.phone}</a> · E-Mail: <a href={`mailto:${o.email}`}>{o.email}</a>
      </p>

      <h2>2. Welche Daten verarbeitet werden</h2>
      <ul>
        <li><strong>Stammdaten:</strong> Name, E-Mail-Adresse, Rolle (Mitarbeiter oder Chef), Bundesland für die Feiertage, Eintrittsdatum, Sollarbeitszeit, Urlaubsanspruch, Anfangssaldo des Überstundenkontos.</li>
        <li><strong>Arbeitszeiten:</strong> Datum, Beginn, Ende und Pausen, optional ein Projekt und eine Beschreibung; dazu, wer einen Eintrag wann angelegt oder geändert hat.</li>
        <li><strong>Abwesenheiten:</strong> Urlaub, Krankmeldungen und sonstige Abwesenheiten mit Zeitraum und Status (bei „Sonstiges“ eine Begründung). Bei längerer Krankheit wird vermerkt, ob die ärztliche Bescheinigung (AU) vorliegt. <em>Diagnosen werden nicht erfasst.</em></li>
        <li><strong>Zugangsdaten:</strong> Passwort (nur als nicht umkehrbarer Hash), die gewählte Darstellung (hell/dunkel) und eine Sitzungskennung.</li>
        <li><strong>Technische Daten beim Aufruf:</strong> IP-Adresse, Zeitpunkt, aufgerufene Adresse und Statuscode in Server-Protokollen.</li>
      </ul>

      <h2>3. Zwecke und Rechtsgrundlagen</h2>
      <ul>
        <li><strong>Durchführung des Beschäftigungsverhältnisses</strong> (Arbeitszeit-, Urlaubs- und Abwesenheitsverwaltung, Überstundenkonto): Art. 6 Abs. 1 lit. b DSGVO i. V. m. § 26 BDSG.</li>
        <li><strong>Gesetzliche Pflichten</strong> (Aufzeichnung der Arbeitszeit, Einhaltung von Pausen- und Ruhezeiten nach dem Arbeitszeitgesetz, Urlaub nach dem Bundesurlaubsgesetz): Art. 6 Abs. 1 lit. c DSGVO.</li>
        <li><strong>Gesundheitsdaten</strong> (Tatsache und Dauer einer Arbeitsunfähigkeit sowie der Eingang der Bescheinigung): Art. 9 Abs. 2 lit. b DSGVO i. V. m. § 26 Abs. 3 BDSG, soweit dies zur Ausübung von Rechten und Pflichten aus dem Arbeitsrecht erforderlich ist.</li>
        <li><strong>Sicherer und stabiler Betrieb</strong> (Server-Protokolle, Fehlersuche, Schutz vor Missbrauch): Art. 6 Abs. 1 lit. f DSGVO – berechtigtes Interesse am Schutz der Anwendung und der Daten.</li>
      </ul>

      <h2>4. Wer die Daten sieht</h2>
      <ul>
        <li><strong>Beschäftigte</strong> sehen ihre eigenen Zeiten, Abwesenheiten, Konten und Hinweise.</li>
        <li><strong>Kolleginnen und Kollegen</strong> sehen im Teamkalender Namen und Zeiträume von Urlaub. Krankheit und sonstige Abwesenheiten erscheinen ihnen ausschließlich als „abwesend“, ohne Grund und ohne Begründung.</li>
        <li><strong>Teamleitung (Rolle „Chef“)</strong> sieht alle Daten der Beschäftigten, bearbeitet Anträge, bestätigt den Eingang von ärztlichen Bescheinigungen und wertet Zeiten, Überstunden und Hinweise zur Einhaltung des Arbeitszeitgesetzes aus.</li>
        <li><strong>Dienstleister:</strong> Die Anwendung wird auf einem Server betrieben, der vom Verantwortlichen verwaltet wird. Eine Weitergabe zu Werbe- oder Analysezwecken findet nicht statt.</li>
      </ul>

      <h2>5. Office-365-Kalender (optional)</h2>
      <p>
        Wenn die Anbindung an einen gemeinsamen Office-365-Kalender aktiviert ist, werden genehmigte Abwesenheiten als ganztägige Termine in diesen
        Kalender geschrieben: Urlaub als „Name – Urlaub“, Krankheit und sonstige Abwesenheiten neutral als „Name – abwesend“. Notizen und Begründungen
        werden nicht übertragen. Anbieter ist Microsoft Ireland Operations Limited; eine Übermittlung in Drittländer kann dabei auf Grundlage
        der EU-Standardvertragsklauseln bzw. des EU-US Data Privacy Framework erfolgen. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO
        (Transparenz der Abwesenheiten im Team).
      </p>

      <h2>6. Cookies und lokale Speicherung</h2>
      <p>
        Es wird ausschließlich ein technisch notwendiges Sitzungs-Cookie („sid“) gesetzt, um dich angemeldet zu halten (Laufzeit 14 Tage, „HttpOnly“,
        über HTTPS „Secure“). Es gibt keine Tracking- oder Analyse-Cookies und keine Einbindung von Drittanbietern (z. B. Schriften, Skripte oder Karten);
        sämtliche Schriften und Skripte werden vom eigenen Server geladen. Rechtsgrundlage ist § 25 Abs. 2 Nr. 2 TDDDG.
      </p>

      <h2>7. Domain und DNS</h2>
      <p>
        Die Domain wird über Cloudflare (Cloudflare, Inc., USA) aufgelöst. Dabei wird deine IP-Adresse beim Aufruf der Domain technisch verarbeitet.
        Cloudflare ist unter dem EU-US Data Privacy Framework zertifiziert. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO.
      </p>

      <h2>8. Speicherdauer</h2>
      <p>
        Zeiten, Abwesenheiten und Konten werden für die Dauer des Beschäftigungsverhältnisses gespeichert und danach so lange aufbewahrt, wie gesetzliche
        Aufbewahrungspflichten bestehen (Arbeitszeitnachweise mindestens zwei Jahre, § 16 Abs. 2 ArbZG; ggf. länger nach handels- und steuerrechtlichen
        Vorgaben). Danach werden sie gelöscht. Server-Protokolle dienen nur dem Betrieb und der Fehlersuche und werden nicht länger als dafür nötig aufbewahrt.
      </p>

      <h2>9. Sicherheit</h2>
      <p>
        Die Verbindung ist per HTTPS verschlüsselt. Passwörter werden mit einem modernen Verfahren (argon2id) nur als Hash gespeichert, gespeicherte
        Zugangsdaten zu Drittsystemen werden verschlüsselt abgelegt. Der Zugriff ist nach Rollen beschränkt, Anmeldeversuche werden begrenzt.
      </p>

      <h2>10. Deine Rechte</h2>
      <p>
        Du hast das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit
        (Art. 20) und Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21). Wende dich dazu an die oben genannten Kontaktdaten.
        Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde beschweren, zum Beispiel bei der Berliner Beauftragten für Datenschutz und
        Informationsfreiheit, Alt-Moabit 59–61, 10555 Berlin.
      </p>

      <h2>11. Pflicht zur Bereitstellung, automatisierte Entscheidungen</h2>
      <p>
        Die genannten Daten sind für die Durchführung des Beschäftigungsverhältnisses und die gesetzlich geforderte Arbeitszeiterfassung erforderlich.
        Eine automatisierte Entscheidungsfindung einschließlich Profiling findet nicht statt. Hinweise zu Pausen und Ruhezeiten sind reine Anzeigen,
        aus denen keine automatischen Entscheidungen folgen.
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
