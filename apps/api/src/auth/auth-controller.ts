import { clientIp } from '../security/client-ip';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Patch,
  Post,
  Query,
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
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  profilePatchSchema,
  resetPasswordSchema,
  changePasswordSchema,
  staffPasswordChangeSchema,
  staffActivitySchema,
  staffSessionStateSchema,
  buyerSessionStateSchema,
  buyerActivitySchema,
  staffRoles,
  refreshSchema,
  requestCodeSchema,
  resendCodeSchema,
  verifyCodeSchema,
  profileSchema,
  tokenResponseSchema,
  codeRequestedSchema,
  realtimeSessionSchema,
  staffSignInSchema,
  staffRecoveryStartSchema,
  staffRecoveryVerifySchema,
  staffResetRequestSchema,
  staffResetCheckSchema,
  staffResetCheckResultSchema,
  staffResetFinishSchema,
  webRefreshSchema,
} from '@auction-ng/shared';
import { AuthService, type SessionTokens } from './auth-service';
import { Public, Roles, type AuthRequest } from './auth-guard';

// Request/response schemas in OpenAPI are explicit because runtime validation uses Zod.
const deviceProperties = {
  deviceId: { type: 'string', format: 'uuid' },
  client: { type: 'string', enum: ['web', 'mobile'] },
};
const deviceRequired = ['deviceId', 'client'];
const responseSchema = (schema: z.ZodType): SchemaObject =>
  z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
  }) as SchemaObject;
const refreshBody = {
  type: 'object' as const,
  additionalProperties: false,
  required: deviceRequired,
  properties: {
    ...deviceProperties,
    refreshToken: {
      type: 'string',
      description: 'Required for mobile; forbidden for web (HttpOnly cookie).',
    },
  },
};

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  private staffBrowser(request: AuthRequest) {
    this.browser(request, 'web');
    if (
      !request.headers.origin ||
      !this.auth.staffOrigins.includes(request.headers.origin)
    )
      throw new ForbiddenException('Use the GiddyDeal staff website.');
  }
  private staffCookie(request: AuthRequest) {
    const values = (request.headers.cookie ?? '')
      .split(';')
      .map((value) => value.trim())
      .filter((value) => value.startsWith('auction_staff_refresh='));
    return values.length === 1
      ? values[0]?.slice('auction_staff_refresh='.length)
      : undefined;
  }
  private staffTokens(response: ServerResponse, result: SessionTokens) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Set-Cookie',
      `auction_staff_refresh=${result.refreshToken}; HttpOnly; SameSite=Strict; Path=/auth/staff; Max-Age=28800${this.auth.local ? '' : '; Secure'}`,
    );
    const { refreshToken, ...publicResult } = result;
    void refreshToken;
    return publicResult;
  }
  @Public()
  @Post('staff/sign-in')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Staff email/password plus Google Authenticator TOTP. No public staff registration.',
  })
  @ApiBody({ schema: responseSchema(staffSignInSchema) })
  @ApiOkResponse({ schema: responseSchema(tokenResponseSchema) })
  async staffSignIn(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    return this.staffTokens(
      response,
      await this.auth.staffSignIn(
        this.parse(staffSignInSchema, body),
        this.ip(request),
        request.headers['user-agent'],
      ),
    );
  }
  @Public()
  @Post('staff/recovery/start')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Check staff password and send email proof before a single-use recovery code can be used.',
  })
  @ApiBody({ schema: responseSchema(staffRecoveryStartSchema) })
  @ApiOkResponse({ schema: responseSchema(codeRequestedSchema) })
  async staffRecoveryStart(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.staffRecoveryStart(
      this.parse(staffRecoveryStartSchema, body),
      this.ip(request),
    );
  }
  @Public()
  @Post('staff/recovery/verify')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Use staff password-bound email proof and one recovery code to issue a fully authenticated staff session.',
  })
  @ApiBody({ schema: responseSchema(staffRecoveryVerifySchema) })
  @ApiOkResponse({ schema: responseSchema(tokenResponseSchema) })
  async staffRecoveryVerify(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    return this.staffTokens(
      response,
      await this.auth.staffRecoveryVerify(
        this.parse(staffRecoveryVerifySchema, body),
        this.ip(request),
        request.headers['user-agent'],
      ),
    );
  }
  @Public()
  @Post('staff/password-reset/request')
  @HttpCode(202)
  @ApiOperation({
    summary:
      'Staff "Forgot password?": emails a single-use 30-minute reset link. Same answer for any address.',
  })
  @ApiBody({ schema: responseSchema(staffResetRequestSchema) })
  async requestStaffReset(@Body() body: unknown, @Req() request: AuthRequest) {
    this.staffBrowser(request);
    return this.auth.requestStaffReset(
      this.parse(staffResetRequestSchema, body),
      this.ip(request),
    );
  }
  @Public()
  @Post('staff/password-reset/check')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Checks a staff reset link and says whether an authenticator code is needed.',
  })
  @ApiBody({ schema: responseSchema(staffResetCheckSchema) })
  @ApiOkResponse({ schema: responseSchema(staffResetCheckResultSchema) })
  async checkStaffReset(@Body() body: unknown, @Req() request: AuthRequest) {
    this.staffBrowser(request);
    return this.auth.checkStaffReset(
      this.parse(staffResetCheckSchema, body),
      this.ip(request),
    );
  }
  @Public()
  @Post('staff/password-reset/finish')
  @HttpCode(204)
  @ApiOperation({
    summary:
      'Sets a new staff password from a reset link (plus authenticator or recovery code when enrolled); signs out every session.',
  })
  @ApiBody({ schema: responseSchema(staffResetFinishSchema) })
  async finishStaffReset(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    await this.auth.finishStaffReset(
      this.parse(staffResetFinishSchema, body),
      this.ip(request),
    );
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Set-Cookie',
      `auction_staff_refresh=; HttpOnly; SameSite=Strict; Path=/auth/staff; Max-Age=0${this.auth.local ? '' : '; Secure'}`,
    );
  }
  @Public()
  @Post('staff/refresh')
  @HttpCode(200)
  @ApiBody({ schema: responseSchema(webRefreshSchema) })
  @ApiOkResponse({ schema: responseSchema(tokenResponseSchema) })
  async staffRefresh(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    const input = this.parse(webRefreshSchema, body);
    return this.staffTokens(
      response,
      await this.auth.refresh(
        input,
        this.staffCookie(request),
        this.ip(request),
        true,
      ),
    );
  }
  private async buyerBrowser(request: AuthRequest) {
    if (!request.identity) throw new UnauthorizedException();
    const session = await this.auth.db.authSession.findUnique({
      where: { id: request.identity.sessionId },
      select: { client: true },
    });
    if (!session) throw new UnauthorizedException();
    this.browser(request, session.client);
    return request.identity;
  }
  @Get('session')
  @Roles('buyer')
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOkResponse({ schema: responseSchema(buyerSessionStateSchema) })
  @ApiOperation({
    summary:
      'Read buyer inactivity and absolute deadlines without extending them.',
  })
  async buyerSession(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const who = await this.buyerBrowser(request);
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.buyerSession(who);
  }
  @Post('activity')
  @HttpCode(200)
  @Roles('buyer')
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiBody({ schema: responseSchema(buyerActivitySchema) })
  @ApiOkResponse({ schema: responseSchema(buyerSessionStateSchema) })
  @ApiOperation({
    summary:
      'Record explicit buyer interaction using server time; never revive an expired session.',
  })
  async buyerActivity(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.parse(buyerActivitySchema, body);
    const who = await this.buyerBrowser(request);
    await this.auth.buyerSessionRate(who.user.id, this.ip(request));
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.buyerSession(who, true);
  }
  @Get('staff/session')
  @Roles(...staffRoles)
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOkResponse({ schema: responseSchema(staffSessionStateSchema) })
  @ApiOperation({
    summary:
      'Read staff inactivity and absolute deadlines without extending them.',
  })
  async staffSession(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    if (!request.identity) throw new UnauthorizedException();
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.staffSession(request.identity);
  }
  @Post('staff/activity')
  @Roles(...staffRoles)
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiBody({ schema: responseSchema(staffActivitySchema) })
  @ApiOkResponse({ schema: responseSchema(staffSessionStateSchema) })
  @ApiOperation({
    summary:
      'Record explicit staff interaction using server time; never revive an expired session.',
  })
  async staffActivity(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    this.parse(staffActivitySchema, body);
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.staffActionRate(request.identity.user.id, this.ip(request));
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.staffSession(request.identity, true);
  }
  @Public()
  @Post('staff/logout')
  @HttpCode(204)
  @ApiBody({ schema: responseSchema(webRefreshSchema) })
  async staffLogout(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    await this.auth.logout(
      this.parse(webRefreshSchema, body),
      this.staffCookie(request),
      this.ip(request),
    );
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Set-Cookie',
      `auction_staff_refresh=; HttpOnly; SameSite=Strict; Path=/auth/staff; Max-Age=0${this.auth.local ? '' : '; Secure'}`,
    );
  }
  private parse<T>(
    schema: {
      safeParse(
        value: unknown,
      ): { success: true; data: T } | { success: false };
    },
    input: unknown,
  ): T {
    const result = schema.safeParse(input);
    if (!result.success)
      throw new BadRequestException('Check the request fields and try again.');
    return result.data;
  }
  private browser(request: AuthRequest, client: string) {
    if (client !== 'web') return;
    const origin = request.headers.origin;
    if (
      !origin ||
      !this.auth.origins.includes(origin) ||
      request.headers['x-auction-client'] !== 'web'
    )
      throw new ForbiddenException('Use an approved GiddyDeal website.');
  }
  private ip(request: AuthRequest) {
    return clientIp(request);
  }
  private cookie(request: AuthRequest): string | undefined {
    const values = (request.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith('auction_refresh='));
    if (values.length !== 1) return undefined;
    return values[0]?.slice('auction_refresh='.length);
  }
  private setCookie(response: ServerResponse, token: string, maxAge = 2592000) {
    response.setHeader(
      'Set-Cookie',
      `auction_refresh=${token}; HttpOnly; SameSite=Strict; Path=/auth; Max-Age=${maxAge}${this.auth.local ? '' : '; Secure'}`,
    );
  }
  private tokens(
    response: ServerResponse,
    result: SessionTokens,
    client: string,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (client === 'mobile') return result;
    this.setCookie(response, result.refreshToken);
    const { refreshToken, ...publicResult } = result;
    void refreshToken;
    return publicResult;
  }
  @Public()
  @Post('request-code')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Password-checked login, verified signup or active-buyer password recovery code request.',
  })
  @ApiBody({ schema: responseSchema(requestCodeSchema) })
  @ApiOkResponse({
    description:
      'Recovery succeeds only for an active buyer account after code dispatch. Ineligible recovery emails return 400. Codes are never in the response.',
    schema: responseSchema(codeRequestedSchema),
  })
  async request(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(requestCodeSchema, body);
    this.browser(request, input.client);
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.requestCode(input, this.ip(request));
  }
  @Public()
  @Post('resend-code')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Send a new code for an open sign-in, sign-up or recovery request without filling the form again.',
  })
  @ApiBody({ schema: responseSchema(resendCodeSchema) })
  @ApiOkResponse({
    description:
      'Returns the new request id. Unknown or used requests get the same answer and no email. 429 within a minute of the last code.',
    schema: responseSchema(codeRequestedSchema),
  })
  async resend(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(resendCodeSchema, body);
    this.browser(request, input.client);
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.resendCode(input, this.ip(request));
  }
  @Public()
  @Post('verify-code')
  @HttpCode(200)
  @ApiBody({
    schema: responseSchema(verifyCodeSchema),
  })
  @ApiOkResponse({
    description:
      'Access token and user; web refresh token is only an HttpOnly cookie.',
    schema: responseSchema(tokenResponseSchema),
  })
  async verify(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(verifyCodeSchema, body);
    this.browser(request, input.client);
    return this.tokens(
      response,
      await this.auth.verifyCode(input, this.ip(request)),
      input.client,
    );
  }
  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiBody({ schema: refreshBody })
  @ApiOkResponse({
    description:
      'Rotated access and refresh credentials. Reuse revokes the token family.',
    schema: responseSchema(tokenResponseSchema),
  })
  async refresh(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(refreshSchema, body);
    this.browser(request, input.client);
    return this.tokens(
      response,
      await this.auth.refresh(
        input,
        input.client === 'web' ? this.cookie(request) : input.refreshToken,
        this.ip(request),
      ),
      input.client,
    );
  }
  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiBody({ schema: refreshBody })
  async logout(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(refreshSchema, body);
    this.browser(request, input.client);
    await this.auth.logout(
      input,
      input.client === 'web' ? this.cookie(request) : input.refreshToken,
      this.ip(request),
    );
    if (input.client === 'web') this.setCookie(response, '', 0);
    response.setHeader('Cache-Control', 'no-store');
  }
  @Get('profile')
  @ApiBearerAuth()
  @ApiHeader({
    name: 'X-Device-Id',
    required: true,
    description: 'The UUID used during sign-in.',
  })
  @ApiOkResponse({
    description:
      'Own profile only; email verification does not verify a phone.',
    schema: responseSchema(profileSchema),
  })
  profile(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    if (!request.identity) throw new UnauthorizedException();
    response.setHeader('Cache-Control', 'no-store');
    return request.identity.user;
  }
  @Patch('profile')
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiBody({ schema: responseSchema(profilePatchSchema) })
  @ApiOkResponse({
    description:
      'Update own name, optional unverified phone and encrypted address; email and role are immutable.',
    schema: responseSchema(profileSchema),
  })
  async updateProfile(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(profilePatchSchema, body);
    if (!request.identity) throw new UnauthorizedException();
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.updateProfile(request.identity, input);
  }
  @Public()
  @Post('reset-password')
  @HttpCode(204)
  @ApiOperation({
    summary:
      'Consume a recovery code to set a password; revoke all buyer sessions. Does not sign in.',
  })
  @ApiBody({ schema: responseSchema(resetPasswordSchema) })
  async resetPassword(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(resetPasswordSchema, body);
    this.browser(request, input.client);
    await this.auth.resetPassword(input, this.ip(request));
    response.setHeader('Cache-Control', 'no-store');
    if (input.client === 'web') this.setCookie(response, '', 0);
  }
  @Post('change-password')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOperation({
    summary: 'Check current password and change it; revoke all buyer sessions.',
  })
  @ApiBody({ schema: responseSchema(changePasswordSchema) })
  async changePassword(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = this.parse(changePasswordSchema, body);
    if (!request.identity) throw new UnauthorizedException();
    if (request.headers['x-auction-client'] === 'web')
      this.browser(request, 'web');
    await this.auth.changePassword(request.identity, input, this.ip(request));
    response.setHeader('Cache-Control', 'no-store');
    this.setCookie(response, '', 0);
  }
  @Post('staff/change-password')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiOperation({
    summary:
      'Change own staff password after verified email and enrolled factor; revoke all own sessions.',
  })
  @ApiBody({ schema: responseSchema(staffPasswordChangeSchema) })
  async changeStaffPassword(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.staffBrowser(request);
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.changeStaffPassword(
      request.identity,
      this.parse(staffPasswordChangeSchema, body),
      this.ip(request),
    );
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Set-Cookie',
      `auction_staff_refresh=; HttpOnly; SameSite=Strict; Path=/auth/staff; Max-Age=0${this.auth.local ? '' : '; Secure'}`,
    );
  }
  @Post('realtime-session')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiHeader({ name: 'X-Device-Id', required: true })
  @ApiBody({
    schema: { type: 'object', additionalProperties: false, properties: {} },
  })
  @ApiOkResponse({ schema: responseSchema(realtimeSessionSchema) })
  @ApiOperation({
    summary:
      'Validate the current buyer or staff session for a realtime connection.',
  })
  realtimeSession(
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    this.parse(z.object({}).strict(), body ?? {});
    this.parse(z.object({}).strict(), query ?? {});
    if (!request.identity) throw new UnauthorizedException();
    response.setHeader('Cache-Control', 'no-store');
    return this.auth.realtimeSession(request.identity);
  }
}
