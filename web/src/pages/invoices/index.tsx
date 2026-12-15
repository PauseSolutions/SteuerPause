import { FileText, Users, Wrench } from 'lucide-react';
import { Navigate, Route, Routes } from 'react-router';
import type { Me } from '../../api';
import { SubNav } from '../../ui';
import { CustomersPage } from './Customers';
import { InvoiceEditor } from './InvoiceEditor';
import { InvoiceList } from './InvoiceList';
import { ServicesPage } from './Services';

/** Rechnungen: Liste, Editor, Kunden und Leistungskatalog (nur mit dem Recht „Rechnungen“) */
export function InvoicesRoutes({ me }: { me: Me }) {
  if (!me.permissions?.some((k) => k === 'invoices' || k === 'invoices_approve' || k === 'invoices_send')) {
    return <div className="card"><p><strong>Kein Zugriff.</strong> Für die Rechnungen fehlt dir das Recht. Bitte die Teamleitung, es dir in den Einstellungen unter „Rechte“ zu geben.</p></div>;
  }
  return (
    <>
      <SubNav label="Rechnungen" items={[{ to: '/rechnungen', label: 'Rechnungen', icon: FileText, end: true }, { to: '/rechnungen/kunden', label: 'Kunden', icon: Users }, { to: '/rechnungen/leistungen', label: 'Leistungen', icon: Wrench }]} />
      <Routes>
        <Route index element={<InvoiceList />} />
        <Route path="kunden" element={<CustomersPage />} />
        <Route path="leistungen" element={<ServicesPage me={me} />} />
        <Route path=":id" element={<InvoiceEditor me={me} />} />
        <Route path="*" element={<Navigate to="/rechnungen" replace />} />
      </Routes>
    </>
  );
}
