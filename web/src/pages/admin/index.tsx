import { CalendarDays, Cloud, FolderKanban, Settings as SettingsIcon } from 'lucide-react';
import { Navigate, Route, Routes } from 'react-router';
import { SubNav } from '../../ui';
import { Holidays } from './Holidays';
import { M365Tab } from './M365';
import { Projects } from './Projects';
import { SettingsTab } from './Settings';

const tabs = [
  { to: '/einstellungen/allgemein', label: 'Allgemein & Sperren', icon: SettingsIcon },
  { to: '/einstellungen/office365', label: 'Office 365', icon: Cloud },
  { to: '/einstellungen/feiertage', label: 'Feiertage', icon: CalendarDays },
  { to: '/einstellungen/projekte', label: 'Projekte', icon: FolderKanban },
];

/** Der einzige Einstieg in die Administration: Einstellungen mit Unterseiten */
export function AdminPage() {
  return (
    <>
      <SubNav items={tabs} label="Einstellungen" />
      <Routes>
        <Route path="allgemein" element={<SettingsTab />} />
        <Route path="office365" element={<M365Tab />} />
        <Route path="feiertage" element={<Holidays />} />
        <Route path="projekte" element={<Projects />} />
        <Route path="*" element={<Navigate to="/einstellungen/allgemein" replace />} />
      </Routes>
    </>
  );
}
