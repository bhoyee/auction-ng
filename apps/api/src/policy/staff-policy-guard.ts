import {
  RequestMethod,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { AuthRequest } from '../auth/auth-guard';
import type { StaffPolicyService } from './staff-policy-service';
import { routeName, sensitivityOf } from './staff-route-sensitivity';

const routes = new WeakMap<object, string>();
/** The endpoint a request is for, such as "GET admin/buyers/:id". */
export function routeOf(context: ExecutionContext) {
  const handler = context.getHandler();
  let route = routes.get(handler);
  if (!route) {
    const method = Reflect.getMetadata('method', handler) as RequestMethod;
    route = routeName(
      RequestMethod[method] ?? 'POST',
      Reflect.getMetadata('path', context.getClass()),
      Reflect.getMetadata('path', handler),
    );
    routes.set(handler, route);
  }
  return route;
}

/** Runs after the permission check, on every staff request. */
export class StaffPolicyGuard implements CanActivate {
  constructor(private readonly policy: StaffPolicyService) {}

  async canActivate(context: ExecutionContext) {
    const { identity, params } = context
      .switchToHttp()
      .getRequest<AuthRequest & { params?: Record<string, string> }>();
    // Public pages have no identity; buyers have their own checks.
    if (identity && this.policy.isStaff(identity)) {
      const route = routeOf(context);
      await this.policy.enforce(identity, sensitivityOf(route), {
        route,
        id: params?.id,
      });
    }
    return true;
  }
}
