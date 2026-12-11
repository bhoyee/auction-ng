import 'reflect-metadata';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { STAFF_PERMISSIONS, staffRoles } from '@auction-ng/shared';

// Default deny for staff (Staff and roles, 2026-12-11): every endpoint a staff
// account can call names the permission it needs. The only exceptions are a
// signed-in person's own account pages, listed below; a new endpoint without
// @Capabilities, @Public or a buyer-only @Roles fails this test.
const OWN_ACCOUNT = new Set([
  'GET auth/profile',
  'PATCH auth/profile',
  'POST auth/change-password',
  'POST auth/staff/change-password',
  'POST auth/realtime-session',
  'GET auth/staff/session',
  'POST auth/staff/activity',
  'GET auth/security',
  'POST auth/security/email',
  'POST auth/security/start',
  'POST auth/security/finish',
  'GET staff/me',
  'GET staff/preferences',
  'POST staff/preferences',
  'POST staff/activity',
  'GET staff/notifications',
  'POST staff/notifications/read',
]);
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === 'generated' ? [] : files(path);
    return /controller\.ts$/.test(name) ? [path] : [];
  });
}
const clean = (...parts: (string | string[] | undefined)[]) =>
  parts
    .flatMap((p) => (Array.isArray(p) ? p.slice(0, 1) : [p]))
    .filter((p): p is string => !!p && p !== '/')
    .map((p) => p.replace(/^\/|\/$/g, ''))
    .join('/');

it('every staff endpoint needs a named permission', async () => {
  const routes: {
    route: string;
    capability?: { permission: string | string[] };
    roles?: string[];
    open: boolean;
  }[] = [];
  for (const file of files(join(__dirname, '../src'))) {
    const mod = (await import(pathToFileURL(file).href)) as Record<
      string,
      unknown
    >;
    for (const value of Object.values(mod)) {
      if (typeof value !== 'function') continue;
      const base = Reflect.getMetadata('path', value) as
        string | string[] | undefined;
      if (base === undefined) continue;
      const proto = (value as { prototype: object }).prototype;
      for (const key of Object.getOwnPropertyNames(proto)) {
        const handler = (proto as Record<string, unknown>)[key];
        if (key === 'constructor' || typeof handler !== 'function') continue;
        const path = Reflect.getMetadata('path', handler) as
          string | string[] | undefined;
        const method = Reflect.getMetadata('method', handler) as
          number | undefined;
        if (path === undefined || method === undefined) continue;
        const read = <T>(k: string) =>
          (Reflect.getMetadata(k, handler) ?? Reflect.getMetadata(k, value)) as
            T | undefined;
        routes.push({
          route: `${METHODS[method]} ${clean(base, path)}`,
          capability: read('auth:capability'),
          roles: read('auth:roles'),
          open: !!read('auth:public'),
        });
      }
    }
  }
  expect(routes.length).toBeGreaterThan(300);
  const staff = new Set<string>(staffRoles);
  const unguarded = routes
    .filter(
      (r) =>
        !r.open &&
        !r.capability &&
        !(r.roles && r.roles.every((role) => !staff.has(role))),
    )
    .map((r) => r.route);
  expect(unguarded.filter((r) => !OWN_ACCOUNT.has(r))).toEqual([]);
  // The list above stays honest: each exception is still a real endpoint.
  for (const r of OWN_ACCOUNT) expect(unguarded).toContain(r);
  // Every capability is a permission that exists.
  for (const r of routes)
    if (r.capability)
      for (const p of [r.capability.permission].flat())
        expect(STAFF_PERMISSIONS as readonly string[]).toContain(p);
});
