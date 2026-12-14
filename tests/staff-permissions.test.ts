import { expect, it } from 'vitest';
import {
  holdsRootPermission,
  staffPermissionsFor,
  STAFF_PERMISSIONS,
} from '../packages/shared/src/staff-permissions';
import { STAFF_PERMISSION_GROUPS } from '../packages/shared/src/staff-permission-labels';
it('gives root administration to admins by default and to others only when assigned', () => {
  expect(staffPermissionsFor('admin')).toEqual([...STAFF_PERMISSIONS]);
  for (const role of ['manager', 'support', 'intake', 'warehouse', 'finance'])
    expect(holdsRootPermission(staffPermissionsFor(role))).toBe(false);
  // Owner decision 2026-12-11: an admin may give them to another role.
  expect(
    staffPermissionsFor('manager', [
      'staff.manage',
      'records.purge',
      'inventory.write',
    ]),
  ).toEqual(['staff.manage', 'records.purge', 'inventory.write']);
});
it('labels every permission exactly once', () => {
  const listed = STAFF_PERMISSION_GROUPS.flatMap((g) =>
    g.items.map((i) => i.permission),
  );
  expect([...listed].sort()).toEqual([...STAFF_PERMISSIONS].sort());
  for (const g of STAFF_PERMISSION_GROUPS)
    for (const i of g.items) {
      expect(i.label.length).toBeGreaterThan(3);
      expect(i.description.length).toBeGreaterThan(3);
    }
});
it('keeps admin-only powers off the default roles', () => {
  for (const p of [
    'auctions.control_all',
    'reconciliation.correct',
    'risk.rules',
    'ledger.check',
    'system.view',
  ] as const) {
    expect(staffPermissionsFor('admin')).toContain(p);
    for (const role of ['manager', 'support', 'finance'])
      expect(staffPermissionsFor(role)).not.toContain(p);
  }
  expect(staffPermissionsFor('manager')).toContain('lots.control');
  expect(staffPermissionsFor('manager')).toContain('buyers.names');
  expect(staffPermissionsFor('support')).not.toContain('buyers.names');
});
it('gives managers operations and refunds but no account control', () => {
  const p = staffPermissionsFor('manager');
  expect(p).toContain('pickup.manage');
  expect(p).toContain('auctions.manage');
  // Owner decision: managers give a refund's first approval, an admin the second.
  expect(p).toContain('refunds.manage');
  expect(p).not.toContain('withdrawals.manage');
  expect(p).not.toContain('staff.manage');
});
it('custom assignments replace rather than add to legacy defaults', () => {
  expect(staffPermissionsFor('manager', ['support.manage'])).toEqual([
    'support.manage',
  ]);
  expect(staffPermissionsFor('manager', [])).toEqual([]);
  expect(staffPermissionsFor('buyer', ['inventory.write'])).toEqual([]);
});
it('retains narrow legacy staff rights', () => {
  expect(staffPermissionsFor('finance')).toContain('withdrawals.manage');
  expect(staffPermissionsFor('warehouse')).not.toContain('auctions.manage');
  expect(staffPermissionsFor('support')).not.toContain('buyers.manage');
});
it('lets admins and managers relist unsold items, and admins grant it to other roles', () => {
  expect(STAFF_PERMISSIONS).toContain('lots.relist');
  expect(staffPermissionsFor('admin')).toContain('lots.relist');
  expect(staffPermissionsFor('manager')).toContain('lots.relist');
  expect(staffPermissionsFor('intake')).not.toContain('lots.relist');
  expect(staffPermissionsFor('intake', ['lots.relist'])).toEqual([
    'lots.relist',
  ]);
});
it('lets admins and managers delete lots by default, not intake', () => {
  expect(staffPermissionsFor('admin')).toContain('lots.delete');
  expect(staffPermissionsFor('manager')).toContain('lots.delete');
  expect(staffPermissionsFor('intake')).not.toContain('lots.delete');
});
