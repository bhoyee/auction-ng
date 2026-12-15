import {
  RequestMethod,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { AuthRequest } from '../auth/auth-guard';
import type { StaffPolicyService } from './staff-policy-service';
import {
  routeName,
  sensitivityOf,
  type Sensitivity,
} from './staff-route-sensitivity';

/** Runs after the permission check, on every staff request. */
export class StaffPolicyGuard implements CanActivate {
  private readonly levels = new WeakMap<object, Sensitivity>();
  constructor(private readonly policy: StaffPolicyService) {}

  private level(context: ExecutionContext) {
    const handler = context.getHandler();
    const known = this.levels.get(handler);
    if (known) return known;
    const method = Reflect.getMetadata('method', handler) as RequestMethod;
    const level = sensitivityOf(
      routeName(
        RequestMethod[method] ?? 'POST',
        Reflect.getMetadata('path', context.getClass()),
        Reflect.getMetadata('path', handler),
      ),
    );
    this.levels.set(handler, level);
    return level;
  }

  async canActivate(context: ExecutionContext) {
    const { identity } = context.switchToHttp().getRequest<AuthRequest>();
    // Public pages have no identity; buyers have their own checks.
    if (identity && this.policy.isStaff(identity))
      await this.policy.enforce(identity, this.level(context));
    return true;
  }
}
