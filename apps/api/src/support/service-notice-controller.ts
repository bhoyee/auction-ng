import {
  Body,
  Controller,
  Get,
  Inject,
  Put,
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
  publicServiceNoticeSchema,
  serviceNoticeStaffSchema,
  serviceNoticeUpdateSchema,
  staffRoles,
} from '@auction-ng/shared';
import {
  Capabilities,
  Public,
  Roles,
  type AuthRequest,
} from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { ServiceNoticeService } from './service-notice-service';

const schema = (value: z.ZodType, io: 'input' | 'output' = 'input') =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io }) as SchemaObject;

@ApiTags('Status message')
@Controller()
export class ServiceNoticeController {
  constructor(
    @Inject(ServiceNoticeService)
    private readonly notices: ServiceNoticeService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get('service-notice')
  @Public()
  @ApiOperation({
    summary:
      'The status message buyers see at the top of every page, or null. Plain text.',
  })
  @ApiOkResponse({ schema: schema(publicServiceNoticeSchema, 'output') })
  async read(@Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader('Cache-Control', 'public, max-age=30');
    return this.notices.read();
  }

  private async who(
    request: AuthRequest,
    response: ServerResponse,
    write = false,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.supportRate(
      request.identity.user.id,
      clientIp(request),
      write,
    );
    return request.identity.user.id;
  }

  @Get('admin/support/service-notice')
  @Roles(...staffRoles)
  @Capabilities('support.manage')
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOperation({
    summary: 'The status message now showing, and whether you may change it.',
  })
  @ApiOkResponse({ schema: schema(serviceNoticeStaffSchema, 'output') })
  async staffRead(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.notices.staffRead(await this.who(request, response));
  }

  @Put('admin/support/service-notice')
  @Roles(...staffRoles)
  @Capabilities('support.lead')
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOperation({
    summary:
      'Show a status message for 1 to 72 hours, or take it down (support team leads and admins). Needs the revision you saw.',
  })
  @ApiBody({ schema: schema(serviceNoticeUpdateSchema) })
  @ApiOkResponse({ schema: schema(serviceNoticeStaffSchema, 'output') })
  async update(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.notices.update(await this.who(request, response, true), body);
  }
}
