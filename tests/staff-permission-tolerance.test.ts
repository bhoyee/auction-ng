import { describe, expect, it } from 'vitest';
import {
  staffAccessSchema,
  staffRoleSaveSchema,
} from '../packages/shared/src/index';

// After a deploy adds a permission, a staff page loaded earlier must still
// sign in (2026-12-02); saving a role still refuses unknown names.
describe('staff permission names from the API', () => {
  it('skips names this page does not know', () => {
    expect(
      staffAccessSchema.parse({
        name: 'Adaeze Okafor',
        roleName: 'Admin',
        permissions: ['dashboard.view', 'brand.new_permission', 'buyers.read'],
      }).permissions,
    ).toEqual(['dashboard.view', 'buyers.read']);
  });
  it('still refuses unknown names when saving a role', () => {
    expect(
      staffRoleSaveSchema.safeParse({
        idempotencyKey: '12345678-1234-4234-8234-123456789012',
        reason: 'Give the team buyer access',
        name: 'Ops manager',
        permissions: ['brand.new_permission'],
      }).success,
    ).toBe(false);
  });
});
