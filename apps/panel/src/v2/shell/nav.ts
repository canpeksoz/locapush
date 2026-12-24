/**
 * Every path the shell links to, and the two navigation lists the sidebar draws (Side artboard,
 * PDF p45). One module so the sidebar, the palette and the shortcuts cannot disagree on a URL.
 */

import {
  Building2,
  CreditCard,
  FileStack,
  House,
  KeyRound,
  LayoutDashboard,
  Plug,
  Rocket,
  Settings,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';

export const paths = {
  root: () => '/',
  signIn: () => '/signin',
  home: (ws: string) => `/w/${ws}`,
  team: (ws: string) => `/w/${ws}/team`,
  billing: (ws: string) => `/w/${ws}/billing`,
  /** Workspace settings (2026-11-09); its only section today is Companies. */
  workspaceSettings: (ws: string) => `/w/${ws}/settings`,
  /** Settings › Companies: the company domains people may be invited from (ruling). */
  companies: (ws: string) => `/w/${ws}/settings/companies`,
  project: (ws: string, project: string) => `/w/${ws}/p/${project}`,
  keys: (ws: string, project: string) => `/w/${ws}/p/${project}/keys`,
  focus: (ws: string, project: string) => `/w/${ws}/p/${project}/keys/focus`,
  releases: (ws: string, project: string) => `/w/${ws}/p/${project}/releases`,
  importExport: (ws: string, project: string) => `/w/${ws}/p/${project}/import-export`,
  integrations: (ws: string, project: string) => `/w/${ws}/p/${project}/integrations`,
  settings: (ws: string, project: string) => `/w/${ws}/p/${project}/settings`,
  /**
   * The auto translation settings (AutoTranslate artboards). A sub page of Settings, which lane C
   * owns under `settings/*`; the sidebar gives it its own item, as the KeysSimple board does.
   */
  autoTranslate: (ws: string, project: string) => `/w/${ws}/p/${project}/settings/auto-translation`,
  onboarding: (project: string) => `/onboarding/${project}`,
} as const;

export type ProjectSection =
  | 'overview'
  | 'keys'
  | 'auto-translate'
  | 'releases'
  | 'import-export'
  | 'integrations'
  | 'settings';

export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  to: string;
  /** Matches only the exact path (Overview, Home); otherwise any path below it is "current". */
  end?: boolean;
  /** Paths below `to` that belong to ANOTHER item (Settings excludes Auto translate). */
  exclude?: string[];
}

export function projectNav(ws: string, project: string): NavItem[] {
  return [
    {
      id: 'overview',
      label: 'Overview',
      icon: LayoutDashboard,
      to: paths.project(ws, project),
      end: true,
    },
    { id: 'keys', label: 'Keys', icon: KeyRound, to: paths.keys(ws, project) },
    {
      id: 'auto-translate',
      label: 'Auto translate',
      icon: Sparkles,
      to: paths.autoTranslate(ws, project),
    },
    { id: 'releases', label: 'Releases', icon: Rocket, to: paths.releases(ws, project) },
    {
      id: 'import-export',
      label: 'Import & Export',
      icon: FileStack,
      to: paths.importExport(ws, project),
    },
    { id: 'integrations', label: 'Integrations', icon: Plug, to: paths.integrations(ws, project) },
    {
      id: 'settings',
      label: 'Settings',
      icon: Settings,
      to: paths.settings(ws, project),
      exclude: [paths.autoTranslate(ws, project)],
    },
  ];
}

export function workspaceNav(ws: string): { top: NavItem[]; bottom: NavItem[] } {
  return {
    top: [{ id: 'home', label: 'Home', icon: House, to: paths.home(ws), end: true }],
    bottom: [
      { id: 'team', label: 'Team', icon: Users, to: paths.team(ws) },
      { id: 'billing', label: 'Billing', icon: CreditCard, to: paths.billing(ws) },
    ],
  };
}

export const WorkspaceIcon = Building2;

/** Whether `pathname` is the item's page (or below it). */
export function isCurrent(item: NavItem, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  if (item.exclude?.some((other) => path === other || path.startsWith(`${other}/`))) return false;
  if (item.end) return path === item.to;
  return path === item.to || path.startsWith(`${item.to}/`);
}

/** The label of the current item, used as the topbar title when the page sets none. */
export function currentLabel(items: readonly NavItem[], pathname: string): string | null {
  return items.find((item) => isCurrent(item, pathname))?.label ?? null;
}

/** A stable avatar colour per project name: the Side board's three swatches, cycled. */
const SWATCHES = ['#2E7D5B', '#C2410C', '#6D5BD0', '#2563A8', '#9D3D6B', '#5B6B2E'];

export function projectColour(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return SWATCHES[hash % SWATCHES.length] ?? SWATCHES[0]!;
}

export function initialOf(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}
