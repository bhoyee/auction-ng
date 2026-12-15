import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  staffConfirmChallengeSchema,
  staffConfirmFinishSchema,
  staffConfirmStartSchema,
  staffConfirmStatusSchema,
  staffRoles,
} from '@auction-ng/shared';
import { Roles, type AuthRequest } from '../auth/auth-guard';
import { clientIp } from '../security/client-ip';
import { StaffPolicyService } from './staff-policy-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;
const parse = <T>(value: z.ZodType<T>, input: unknown) => {
  const result = value.safeParse(input);
  if (!result.success)
    throw new BadRequestException('Check the confirmation fields.');
  return result.data;
};

@ApiTags('Account security')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles(...staffRoles)
@Controller('auth/staff/confirm')
export class StaffConfirmController {
  constructor(
    @Inject(StaffPolicyService) private readonly policy: StaffPolicyService,
  ) {}
  private owner(req: AuthRequest, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return req.identity;
  }
  @Get()
  @ApiOperation({
    summary:
      'Whether this staff sign-in may carry on, must be confirmed, or must turn on two-step sign-in first.',
  })
  @ApiOkResponse({ schema: schema(staffConfirmStatusSchema) })
  status(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.policy.status(this.owner(req, res));
  }
  @Post('start')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Staff without an authenticator: check the password and email a five-minute code bound to this sign-in.',
  })
  @ApiBody({ schema: schema(staffConfirmStartSchema) })
  @ApiOkResponse({ schema: schema(staffConfirmChallengeSchema) })
  start(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.policy.start(
      this.owner(req, res),
      parse(staffConfirmStartSchema, body),
      clientIp(req),
    );
  }
  @Post('finish')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Confirm with the authenticator or a recovery code, or with the emailed code when no authenticator is on. Opens sensitive actions for ten minutes.',
  })
  @ApiBody({ schema: schema(staffConfirmFinishSchema) })
  @ApiOkResponse({ schema: schema(staffConfirmStatusSchema) })
  finish(
    @Body() body: unknown,
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.policy.finish(
      this.owner(req, res),
      parse(staffConfirmFinishSchema, body),
      clientIp(req),
    );
  }
}
