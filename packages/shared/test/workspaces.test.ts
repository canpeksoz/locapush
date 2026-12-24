/**
 * The role table, cell by cell. The UI lanes bind to these helpers and `firestore.rules` plus
 * `functions/src/workspaces/authorize.ts` enforce the same table, so a cell changing here without
 * the other two is a drift — written out as an explicit matrix rather than derived, so a change to
 * one role is a visible line in the diff.
 */

import { describe, expect, it } from 'vitest';
import {
  canArchiveProject,
  canAssignRole,
  canEditKeys,
  canEditProjectSettings,
  canManageEngineKeys,
  canManageMembers,
  canPublish,
  canWriteLocale,
  isWorkspaceRole,
  panelRole,
  WORKSPACE_ROLES,
  workspaceRoleForLegacyMember,
  type WorkspaceRole,
} from '../src/workspaces';

type Row = [
  role: WorkspaceRole,
  editKeys: boolean,
  publish: boolean,
  settings: boolean,
  manageMembers: boolean,
  archiveProject: boolean,
  manageEngineKeys: boolean,
];

const TABLE: readonly Row[] = [
  ['owner', true, true, true, true, true, true],
  ['admin', true, true, true, true, true, true],
  ['developer', true, true, true, false, false, false],
  ['translator', false, false, false, false, false, false],
  ['viewer', false, false, false, false, false, false],
];

describe('the role table', () => {
  it('covers every role exactly once, so the matrix below is not measuring a subset', () => {
    expect(TABLE.map(([role]) => role)).toEqual([...WORKSPACE_ROLES]);
    expect(WORKSPACE_ROLES).toHaveLength(5);
  });

  it.each(TABLE)(
    '%s: editKeys=%s publish=%s settings=%s manageMembers=%s archiveProject=%s manageEngineKeys=%s',
    (role, editKeys, publish, settings, manageMembers, archiveProject, manageEngineKeys) => {
      expect(canEditKeys(role)).toBe(editKeys);
      expect(canPublish(role)).toBe(publish);
      expect(canEditProjectSettings(role)).toBe(settings);
      expect(canManageMembers(role)).toBe(manageMembers);
      expect(canArchiveProject(role)).toBe(archiveProject);
      expect(canManageEngineKeys(role)).toBe(manageEngineKeys);
    },
  );
});

describe('panelRole', () => {
  it('makes a connector space read-only for every member and leaves every other workspace alone', () => {
    for (const role of WORKSPACE_ROLES) {
      expect(panelRole('mcp-someone', role)).toBe('viewer');
      expect(panelRole('operator', role)).toBe(role);
      expect(panelRole('mcpherson', role)).toBe(role);
    }
  });
});

describe('canWriteLocale', () => {
  it('lets the three editing roles write any locale, the source included', () => {
    for (const role of ['owner', 'admin', 'developer'] as const) {
      expect(canWriteLocale({ role }, 'tr', 'en')).toBe(true);
      expect(canWriteLocale({ role }, 'en', 'en')).toBe(true);
    }
  });

  it('lets a translator write only their own locales', () => {
    const translator = { role: 'translator' as const, locales: ['tr', 'de'] };
    expect(canWriteLocale(translator, 'tr', 'en')).toBe(true);
    expect(canWriteLocale(translator, 'de', 'en')).toBe(true);
    expect(canWriteLocale(translator, 'es', 'en')).toBe(false);
  });

  it('never lets a translator write the source locale, even when it is listed', () => {
    expect(canWriteLocale({ role: 'translator', locales: ['en', 'tr'] }, 'en', 'en')).toBe(false);
  });

  it('treats a translator with no locales as able to write nothing', () => {
    expect(canWriteLocale({ role: 'translator' }, 'tr', 'en')).toBe(false);
    expect(canWriteLocale({ role: 'translator', locales: [] }, 'tr', 'en')).toBe(false);
  });

  it('never lets a viewer write, whatever locales the document carries', () => {
    expect(canWriteLocale({ role: 'viewer', locales: ['tr'] }, 'tr', 'en')).toBe(false);
  });
});

describe('canAssignRole', () => {
  it('lets only managers assign anything', () => {
    for (const actor of ['developer', 'translator', 'viewer'] as const) {
      expect(canAssignRole(actor, 'viewer', 'translator')).toBe(false);
      expect(canAssignRole(actor, undefined, 'viewer')).toBe(false);
    }
  });

  it('lets an admin move non-owners between non-owner roles and invite them', () => {
    expect(canAssignRole('admin', 'viewer', 'developer')).toBe(true);
    expect(canAssignRole('admin', 'developer', 'admin')).toBe(true);
    expect(canAssignRole('admin', undefined, 'translator')).toBe(true);
  });

  it('keeps ownership out of an admin’s hands in both directions', () => {
    expect(canAssignRole('admin', 'developer', 'owner')).toBe(false);
    expect(canAssignRole('admin', 'owner', 'admin')).toBe(false);
    expect(canAssignRole('admin', undefined, 'owner')).toBe(false);
  });

  it('lets an owner grant and take away ownership', () => {
    expect(canAssignRole('owner', 'admin', 'owner')).toBe(true);
    expect(canAssignRole('owner', 'owner', 'admin')).toBe(true);
  });
});

describe('isWorkspaceRole', () => {
  it('accepts the five roles and nothing else', () => {
    for (const role of WORKSPACE_ROLES) expect(isWorkspaceRole(role)).toBe(true);
    // The legacy project role `editor` is NOT a workspace role: the two models must not blur.
    for (const value of ['editor', 'Owner', '', null, undefined, 1, ['admin']]) {
      expect(isWorkspaceRole(value)).toBe(false);
    }
  });
});

describe('workspaceRoleForLegacyMember', () => {
  it('makes every legacy member an admin, whatever their unenforced legacy role said', () => {
    expect(workspaceRoleForLegacyMember('viewer')).toBe('admin');
    expect(workspaceRoleForLegacyMember('editor')).toBe('admin');
    expect(workspaceRoleForLegacyMember(undefined)).toBe('admin');
  });
});
