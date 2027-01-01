import { Archive, Bell, History, TriangleAlert, CalendarDays, Cloud, Database, FolderKanban, KeyRound, KeySquare, LayoutTemplate, Receipt, Wrench, Settings as SettingsIcon } from 'lucide-react';
import { Navigate, Route, Routes } from 'react-router';
import { SubNav } from '../../ui';
import { Holidays } from './Holidays';
import { NotificationsTab } from './Notifications';
import { M365Tab } from './M365';
import { Clients } from './Clients';
import { ApiKeysTab } from './ApiKeys';
import { BackupTab } from './Backup';
import { DangerZoneTab } from './DangerZone';
import { AuditLogTab } from './AuditLog';
import { DatevTab } from './Datev';
import { InvoiceSettingsTab } from './InvoiceSettings';
import { RightsTab } from './Rights';
import { ServicesTab } from '../invoices/Services';
import { TemplatesTab } from './Templates';
import { SettingsTab } from './Settings';

const tabs = [
  { to: '/einstellungen/allgemein', label: 'Allgemein & Sperren', icon: SettingsIcon },
  { to: '/einstellungen/rechte', label: 'Rechte', icon: KeyRound },
  { to: '/einstellungen/rechnungen', label: 'Rechnungen', icon: Receipt },
  { to: '/einstellungen/leistungen', label: 'Leistungen', icon: Wrench },
  { to: '/einstellungen/vorlagen', label: 'Rechnungsvorlagen', icon: LayoutTemplate },
  { to: '/einstellungen/api', label: 'API-Schlüssel', icon: KeySquare },
  { to: '/einstellungen/office365', label: 'Office 365', icon: Cloud },
  { to: '/einstellungen/benachrichtigungen', label: 'Benachrichtigungen', icon: Bell },
  { to: '/einstellungen/feiertage', label: 'Feiertage', icon: CalendarDays },
  { to: '/einstellungen/mandanten', label: 'Mandanten', icon: FolderKanban },
  { to: '/einstellungen/datev', label: 'DATEV', icon: Database },
  { to: '/einstellungen/export', label: 'Export / Import', icon: Archive },
  { to: '/einstellungen/aktivitaeten', label: 'Aktivitäten', icon: History },
  { to: '/einstellungen/danger-zone', label: 'Danger Zone', icon: TriangleAlert },
];

/** Der einzige Einstieg in die Administration: Einstellungen mit Unterseiten */
export function AdminPage() {
  return (
    <>
      <SubNav items={tabs} label="Einstellungen" />
      <Routes>
        <Route path="allgemein" element={<SettingsTab />} />
        <Route path="rechte" element={<RightsTab />} />
        <Route path="rechnungen" element={<InvoiceSettingsTab />} />
        <Route path="leistungen" element={<ServicesTab />} />
        <Route path="vorlagen" element={<TemplatesTab />} />
        <Route path="api" element={<ApiKeysTab />} />
        <Route path="office365" element={<M365Tab />} />
        <Route path="benachrichtigungen" element={<NotificationsTab />} />
        <Route path="feiertage" element={<Holidays />} />
        <Route path="mandanten" element={<Clients />} />
        <Route path="datev" element={<DatevTab />} />
        <Route path="export" element={<BackupTab />} />
        <Route path="aktivitaeten" element={<AuditLogTab />} />
        <Route path="danger-zone" element={<DangerZoneTab />} />
        <Route path="projekte" element={<Navigate to="/einstellungen/mandanten" replace />} />
        <Route path="*" element={<Navigate to="/einstellungen/allgemein" replace />} />
      </Routes>
    </>
  );
}
