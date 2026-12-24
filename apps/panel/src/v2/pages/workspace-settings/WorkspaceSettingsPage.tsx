/**
 * Workspace settings (`/w/:ws/settings/*`, 2026-11-09). One section today: Companies, the company
 * email domains people may be invited from (only once the
 * company is registered here). Laid out like a project's Settings page: a sub-nav, then the
 * section, so a second section is one entry in {@link WORKSPACE_SETTINGS_SECTIONS} and one route.
 */

import { NavLink, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { PageBody, useTopbar } from '../overview/parts';
import { CompaniesSettings } from './CompaniesSettings';

export const WORKSPACE_SETTINGS_SECTIONS = [{ path: 'companies', label: 'Companies' }] as const;

export default function WorkspaceSettingsPage() {
  useTopbar({ title: 'Workspace settings' });
  const { ws = '' } = useParams();
  return (
    <PageBody label="Workspace settings">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[180px_1fr]">
        <nav aria-label="Workspace settings">
          <ul className="flex gap-1 overflow-x-auto md:flex-col">
            {WORKSPACE_SETTINGS_SECTIONS.map((section) => (
              <li key={section.path}>
                <NavLink
                  to={`/w/${ws}/settings/${section.path}`}
                  className={({ isActive }) =>
                    cn(
                      'rounded-control focus-visible:ring-ring/30 block px-2.5 py-1.5 text-[13px] whitespace-nowrap outline-none focus-visible:ring-[3px]',
                      isActive
                        ? 'bg-accent text-foreground font-medium'
                        : 'text-muted-foreground hover:text-foreground',
                    )
                  }
                >
                  {section.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="max-w-[720px] min-w-0">
          <Routes>
            <Route index element={<Navigate to="companies" replace />} />
            <Route path="companies" element={<CompaniesSettings ws={ws} />} />
            <Route path="*" element={<Navigate to="companies" replace />} />
          </Routes>
        </div>
      </div>
    </PageBody>
  );
}
