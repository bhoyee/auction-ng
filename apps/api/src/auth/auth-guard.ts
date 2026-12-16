import {
  ForbiddenException,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { IncomingMessage } from 'node:http';
import { AuthService, type AuthIdentity } from './auth-service';
import { buyerRowRulesOn } from '../database/buyer-rows';
import { requestContext } from '../security/request-context';

/**
 * The permission an endpoint needs; a list means any one of them (the
 * service then checks the exact one). Staff endpoints without it are refused
 * unless they are a person's own account pages (endpoint-permissions test).
 */
export const Capabilities = (
  permission: string | readonly string[],
  allowBuyer = false,
) => SetMetadata('auth:capability', { permission, allowBuyer });
export const Public = () => SetMetadata('auth:public', true);
export const Roles = (...roles: string[]) => SetMetadata('auth:roles', roles);
export type AuthRequest = IncomingMessage & { identity?: AuthIdentity };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext) {
    if (
      this.reflector.getAllAndOverride<boolean>('auth:public', [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const authorization = request.headers.authorization;
    const device = request.headers['x-device-id'];
    request.identity = await this.auth.authenticate(
      authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined,
      typeof device === 'string' ? device : undefined,
    );
    const origin = requestContext();
    if (origin) {
      origin.sessionId = request.identity.sessionId;
      if (request.identity.user.role === 'buyer' && buyerRowRulesOn())
        origin.buyerId = request.identity.user.id;
    }
    return true;
  }
}
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    /** Told about pages a signed-in person may not open. */
    private readonly onRefused?: (
      identity: AuthIdentity,
      context: ExecutionContext,
    ) => Promise<void>,
  ) {}
  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    if (this.allowed(context)) return true;
    const refusal = new ForbiddenException(
      'Your account does not have permission.',
    );
    const { identity } = context.switchToHttp().getRequest<AuthRequest>();
    if (!identity || !this.onRefused) throw refusal;
    return this.onRefused(identity, context).then(() => {
      throw refusal;
    });
  }
  private allowed(context: ExecutionContext) {
    const capability = this.reflector.getAllAndOverride<{
      permission: string | readonly string[];
      allowBuyer: boolean;
    }>('auth:capability', [context.getHandler(), context.getClass()]);
    if (capability) {
      const identity = context
        .switchToHttp()
        .getRequest<AuthRequest>().identity;
      const needed: readonly string[] =
        typeof capability.permission === 'string'
          ? [capability.permission]
          : capability.permission;
      if (
        identity &&
        ((capability.allowBuyer && identity.user.role === 'buyer') ||
          identity.permissions?.some((p) => needed.includes(p)))
      )
        return true;
      return false;
    }
    const roles = this.reflector.getAllAndOverride<string[]>('auth:roles', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles) return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    return !!request.identity && roles.includes(request.identity.user.role);
  }
}
