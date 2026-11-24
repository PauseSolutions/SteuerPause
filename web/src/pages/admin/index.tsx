import type { Me } from '../../api';
import { Holidays } from './Holidays';
import { M365Tab } from './M365';
import { Projects } from './Projects';
import { SettingsTab } from './Settings';
import { Users } from './Users';

export type AdminTab = 'users' | 'projects' | 'holidays' | 'settings' | 'm365';

export function AdminPage({ me, tab }: { me: Me; tab: AdminTab }) {
  return (
    <>
      {tab === 'users' && <Users me={me} />}
      {tab === 'projects' && <Projects />}
      {tab === 'holidays' && <Holidays />}
      {tab === 'settings' && <SettingsTab />}
      {tab === 'm365' && <M365Tab />}
    </>
  );
}
