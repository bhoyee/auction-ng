import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  SCHEDULE_MAX_ATTACHMENT_BYTES,
  canOpenReport,
  companyDetailsSchema,
  describeRange,
  exportFileStem,
  maskEmail,
  nextRunAt,
  reportDescriptions,
  reportPath,
  scheduleAdminsSchema,
  scheduleInputSchema,
  scheduleLabel,
  scheduleListSchema,
  schedulePeriod,
  scheduleQuerySchema,
  scheduleReportQuery,
  scheduleRunListSchema,
  scheduleSchema,
  scheduleTestResultSchema,
  scheduleTitle,
  type ReportId,
  type ScheduleFrequency,
  type ScheduleFormat,
  type ScheduleRunStatus,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../../auth/auth-service';
import { staffAccess } from '../../auth/staff-access';
import {
  EmailDeliveryError,
  createMailDelivery,
  type EmailAttachment,
  type MailDelivery,
} from '../../email/mail-delivery';
import { Prisma } from '../../generated/prisma/client';
import { parseInput, type Tx } from '../../lot-setup/lot-setup-base';
import { decryptPii, encryptPii, hashPii } from '../../security/pii';
import type { StaffAdminService } from '../../staff-admin/staff-admin-service';
import { staffEmailMode } from '../../staff-admin/staff-activity-service';
import { reportPdf, reportXlsx, kpiSummary } from '../exports/render-report';
import type { ReportService } from '../report-service';
import { UNSUBSCRIBE_LINKS, reportSigningKey } from '../signing-key';
import { reportEmail, staffOrigin } from './report-email';

// Scheduled email reports (Reports part 4, 2026-12-11). Only admin accounts
// receive them, plus addresses an admin adds (owner decision). Each period is
// one run row, so a restarted worker can never send a period twice, and each
// recipient is one delivery row, so a retry only reaches people not yet sent.

const id = z.uuid();
const MAX_ATTEMPTS = 3;
const RUNS_PER_TICK = 2;
const SCHEDULES_PER_TICK = 20;
const LOCK_MS = 10 * 60_000;
const HEARTBEAT_MS = 60_000;
const CONTENT_TYPE: Record<ScheduleFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
const FORMAT_LABEL: Record<ScheduleFormat, string> = {
  pdf: 'PDF',
  xlsx: 'Excel',
};

type Schedule = Prisma.ReportScheduleGetPayload<object>;
type Run = Prisma.ReportRunGetPayload<object>;
type Recipient = Prisma.ReportScheduleRecipientGetPayload<object>;
/**
 * A 400 whose message reaches the person: the API shows only field errors'
 * own words, so these name the whole form.
 */
const formError = (message: string) =>
  new BadRequestException({ code: 'FIELD_ERROR', field: 'form', message });
/** A send that should be tried again later (network, storage, not ready). */
class TryAgain extends Error {}

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const normalEmail = (e: string) => e.trim().toLowerCase();
const emailHash = (e: string) => hashPii(normalEmail(e), 'email');

export class ReportScheduleService {
  private readonly unsubscribeKey: Buffer;
  private mailer: MailDelivery | undefined;

  constructor(
    private readonly staff: StaffAdminService,
    private readonly reports: ReportService,
    mail?: MailDelivery,
  ) {
    this.unsubscribeKey = reportSigningKey(UNSUBSCRIBE_LINKS);
    this.mailer = mail;
  }
  private get db() {
    return this.staff.ledger.db;
  }
  private get mail() {
    this.mailer ??= createMailDelivery(
      process.env.AUTH_MODE,
      process.env,
      'reports@auction-ng.test',
    );
    return this.mailer;
  }

  // ------------------------------------------------------------ access --

  private async manager(tx: Tx, who: AuthIdentity) {
    const { user, permissions } = await staffAccess(tx, who.user.id);
    if (!permissions.includes('reports.manage'))
      throw new ForbiddenException(
        'Your account can’t schedule reports. Ask an admin for access.',
      );
    await this.staff.actor(tx, who, 'reports.manage');
    return { permissions, isAdmin: user.role === 'admin' };
  }
  private reportAllowed(report: string, permissions: readonly string[]) {
    if (!canOpenReport(report as ReportId, permissions))
      throw new ForbiddenException(
        'Your account can’t open this report, so it can’t schedule it.',
      );
  }
  private async schedule(tx: Tx, scheduleId: unknown) {
    const parsed = id.safeParse(scheduleId);
    const row = parsed.success
      ? await tx.reportSchedule.findFirst({
          where: { id: parsed.data, status: { not: 'deleted' } },
        })
      : null;
    if (!row)
      throw new NotFoundException('We couldn’t find that scheduled report.');
    return row;
  }
  private static isAdminAccount(u: {
    role: string;
    status: string;
    archivedAt: Date | null;
  }) {
    return u.role === 'admin' && u.status === 'active' && !u.archivedAt;
  }
  private async checkAdmins(tx: Tx, ids: readonly string[]) {
    if (!ids.length) return;
    const users = await tx.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, role: true, status: true, archivedAt: true },
    });
    const ok = new Set(
      users.filter(ReportScheduleService.isAdminAccount).map((u) => u.id),
    );
    if (ids.some((i) => !ok.has(i)))
      throw formError(
        'Reports go only to active admins. Remove anyone who isn’t an admin.',
      );
  }

  // ---------------------------------------------------------- staff API --

  async list(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const { permissions, isAdmin } = await this.manager(tx, who);
      const rows = await tx.reportSchedule.findMany({
        where: { status: { not: 'deleted' } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
        include: {
          createdBy: { select: { name: true } },
          recipients: {
            where: { removedAt: null },
            orderBy: { createdAt: 'asc' },
            include: { user: { select: { name: true } } },
          },
        },
      });
      return scheduleListSchema.parse({
        canAddEmails: isAdmin,
        items: rows
          .filter((r) => canOpenReport(r.report as ReportId, permissions))
          .map((r) => this.view(r, isAdmin)),
      });
    });
  }

  private view(
    r: Schedule & {
      createdBy: { name: string | null };
      recipients: (Recipient & { user: { name: string | null } | null })[];
    },
    isAdmin: boolean,
  ) {
    return scheduleSchema.parse({
      id: r.id,
      report: r.report,
      title: scheduleTitle(
        r.report as ReportId,
        r.frequency as ScheduleFrequency,
      ),
      query: scheduleQuerySchema.parse(r.query),
      formats: r.formats,
      frequency: r.frequency,
      sendHour: r.sendHour,
      weekday: r.weekday,
      monthDay: r.monthDay,
      label: scheduleLabel({
        frequency: r.frequency as ScheduleFrequency,
        sendHour: r.sendHour,
        weekday: r.weekday,
        monthDay: r.monthDay,
      }),
      status: r.status,
      pausedReason: r.pausedReason,
      nextRunAt: r.nextRunAt.toISOString(),
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      lastStatus: r.lastStatus,
      createdBy: r.createdBy.name ?? 'GiddyDeal staff',
      // Schedules with added addresses are an admin's to change or resume.
      canEdit: isAdmin || !r.recipients.some((x) => x.emailHash),
      admins: r.recipients
        .filter((x) => x.userId)
        .map((x) => ({
          id: x.userId as string,
          name: x.user?.name ?? 'Admin',
        })),
      emails: r.recipients
        .filter((x) => x.emailCiphertext)
        .map((x) => {
          const email = decryptPii(
            Buffer.from(x.emailCiphertext as Uint8Array),
            'email',
          );
          return isAdmin ? email : (maskEmail(email) ?? 'hidden');
        }),
    });
  }

  async admins(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.manager(tx, who);
      const users = await tx.user.findMany({
        where: { role: 'admin', status: 'active', archivedAt: null },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 50,
      });
      return scheduleAdminsSchema.parse({
        items: users.map((u) => ({ id: u.id, name: u.name ?? 'Admin' })),
      });
    });
  }

  async create(who: AuthIdentity, input: unknown) {
    const v = parseInput(scheduleInputSchema, input);
    const scheduleId = await this.db.$transaction(async (tx) => {
      const { permissions, isAdmin } = await this.manager(tx, who);
      this.reportAllowed(v.report, permissions);
      if (v.emails?.length && !isAdmin)
        throw new ForbiddenException(
          'Only admins can add email addresses to a scheduled report.',
        );
      if (!v.admins.length && !v.emails?.length)
        throw formError('Pick at least one admin or add an email address.');
      await this.checkAdmins(tx, v.admins);
      const row = await tx.reportSchedule.create({
        data: {
          createdById: who.user.id,
          report: v.report,
          query: v.query,
          formats: [...v.formats],
          frequency: v.frequency,
          sendHour: v.sendHour,
          weekday: v.weekday,
          monthDay: v.monthDay,
          nextRunAt: nextRunAt(v),
        },
      });
      await this.syncRecipients(tx, who, row.id, v.admins, v.emails);
      await this.audit(tx, who.user.id, 'report.schedule_created', row.id, {
        ...this.auditShape(v),
      });
      return row.id;
    });
    return this.one(who, scheduleId);
  }

  async update(who: AuthIdentity, scheduleId: unknown, input: unknown) {
    const v = parseInput(scheduleInputSchema, input);
    await this.db.$transaction(async (tx) => {
      const { permissions, isAdmin } = await this.manager(tx, who);
      const before = await this.schedule(tx, scheduleId);
      this.reportAllowed(before.report, permissions);
      this.reportAllowed(v.report, permissions);
      if (v.emails !== undefined && !isAdmin)
        throw new ForbiddenException(
          'Only admins can add, change or remove email addresses.',
        );
      if (!isAdmin) await this.adminOnlyIfOutside(tx, before.id);
      await this.checkAdmins(tx, v.admins);
      const sameTiming =
        before.frequency === v.frequency &&
        before.sendHour === v.sendHour &&
        before.weekday === v.weekday &&
        before.monthDay === v.monthDay;
      await tx.reportSchedule.update({
        where: { id: before.id },
        data: {
          report: v.report,
          query: v.query,
          formats: [...v.formats],
          frequency: v.frequency,
          sendHour: v.sendHour,
          weekday: v.weekday,
          monthDay: v.monthDay,
          // Same timing keeps a send that is due but not yet queued.
          nextRunAt: sameTiming ? before.nextRunAt : nextRunAt(v),
          updatedAt: new Date(),
        },
      });
      await this.syncRecipients(tx, who, before.id, v.admins, v.emails);
      if (
        !(await tx.reportScheduleRecipient.count({
          where: { scheduleId: before.id, removedAt: null },
        }))
      )
        throw formError('Pick at least one admin or add an email address.');
      await this.audit(tx, who.user.id, 'report.schedule_updated', before.id, {
        ...this.auditShape(v),
      });
    });
    return this.one(who, scheduleId);
  }

  /**
   * A schedule that also goes to addresses an admin added can only be
   * changed or resumed by an admin: what leaves the company is theirs to
   * decide (owner rule, 2026-12-11). Pausing and deleting stay open.
   */
  private async adminOnlyIfOutside(tx: Tx, scheduleId: string) {
    const outside = await tx.reportScheduleRecipient.count({
      where: { scheduleId, removedAt: null, emailHash: { not: null } },
    });
    if (outside)
      throw new ForbiddenException(
        'This report also goes to addresses an admin added, so only an admin can change or resume it.',
      );
  }

  /** Brings the live recipients in line with the lists; history is kept. */
  private async syncRecipients(
    tx: Tx,
    who: AuthIdentity,
    scheduleId: string,
    admins: readonly string[],
    emails: readonly string[] | undefined,
  ) {
    const current = await tx.reportScheduleRecipient.findMany({
      where: { scheduleId },
    });
    const now = new Date();
    const wantAdmins = new Set(admins);
    for (const r of current.filter((r) => r.userId)) {
      const want = wantAdmins.has(r.userId as string);
      if (want && r.removedAt)
        await tx.reportScheduleRecipient.update({
          where: { id: r.id },
          data: {
            removedAt: null,
            removedReason: null,
            addedById: who.user.id,
          },
        });
      if (!want && !r.removedAt)
        await tx.reportScheduleRecipient.update({
          where: { id: r.id },
          data: { removedAt: now, removedReason: 'removed' },
        });
      wantAdmins.delete(r.userId as string);
    }
    for (const userId of wantAdmins)
      await tx.reportScheduleRecipient.create({
        data: { scheduleId, userId, addedById: who.user.id },
      });
    if (emails === undefined) return;
    const wanted = new Map(emails.map((e) => [emailHash(e), normalEmail(e)]));
    for (const r of current.filter((r) => r.emailHash)) {
      const hash = r.emailHash as string;
      const want = wanted.has(hash);
      // Someone who used the stop link is never added back by a save.
      if (want && r.removedReason === 'unsubscribed')
        throw formError(
          'One of these addresses asked to stop getting this report, so it can’t be added again. Remove it and save.',
        );
      if (want && r.removedAt)
        await tx.reportScheduleRecipient.update({
          where: { id: r.id },
          data: {
            removedAt: null,
            removedReason: null,
            addedById: who.user.id,
          },
        });
      if (!want && !r.removedAt)
        await tx.reportScheduleRecipient.update({
          where: { id: r.id },
          data: { removedAt: now, removedReason: 'removed' },
        });
      wanted.delete(hash);
    }
    for (const [hash, email] of wanted)
      await tx.reportScheduleRecipient.create({
        data: {
          scheduleId,
          emailHash: hash,
          emailCiphertext: encryptPii(email, 'email'),
          addedById: who.user.id,
        },
      });
  }

  private auditShape(v: z.output<typeof scheduleInputSchema>) {
    return {
      report: v.report,
      query: v.query,
      formats: v.formats,
      timing: scheduleLabel(v),
      admins: v.admins,
      emails: v.emails?.map((e) => maskEmail(e)),
    };
  }
  private async audit(
    tx: Tx,
    actorId: string | null,
    action: string,
    entityId: string,
    after: unknown,
  ) {
    await tx.auditLog.create({
      data: {
        actorId,
        action,
        entityType: 'report_schedule',
        entityId,
        afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
      },
    });
  }

  private async one(who: AuthIdentity, scheduleId: unknown) {
    const list = await this.list(who);
    const found = list.items.find((s) => s.id === scheduleId);
    if (!found)
      throw new NotFoundException('We couldn’t find that scheduled report.');
    return found;
  }

  async setStatus(
    who: AuthIdentity,
    scheduleId: unknown,
    status: 'active' | 'paused' | 'deleted',
  ) {
    await this.db.$transaction(async (tx) => {
      const { permissions, isAdmin } = await this.manager(tx, who);
      const row = await this.schedule(tx, scheduleId);
      this.reportAllowed(row.report, permissions);
      if (status === 'active' && !isAdmin)
        await this.adminOnlyIfOutside(tx, row.id);
      await tx.reportSchedule.update({
        where: { id: row.id },
        data: {
          status,
          pausedReason: null,
          updatedAt: new Date(),
          // Resuming never sends the periods missed while paused.
          ...(status === 'active'
            ? {
                nextRunAt: nextRunAt({
                  frequency: row.frequency as ScheduleFrequency,
                  sendHour: row.sendHour,
                  weekday: row.weekday,
                  monthDay: row.monthDay,
                }),
              }
            : {}),
        },
      });
      await this.audit(
        tx,
        who.user.id,
        status === 'active'
          ? 'report.schedule_resumed'
          : status === 'paused'
            ? 'report.schedule_paused'
            : 'report.schedule_deleted',
        row.id,
        { status },
      );
    });
    return status === 'deleted' ? { deleted: true } : this.one(who, scheduleId);
  }

  async runs(who: AuthIdentity, scheduleId: unknown) {
    return this.db.$transaction(async (tx) => {
      const { permissions } = await this.manager(tx, who);
      const row = await this.schedule(tx, scheduleId);
      this.reportAllowed(row.report, permissions);
      const runs = await tx.reportRun.findMany({
        where: { scheduleId: row.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
      });
      const counts = await tx.reportRunDelivery.groupBy({
        by: ['runId', 'status'],
        where: { runId: { in: runs.map((r) => r.id) } },
        _count: { _all: true },
      });
      const count = (runId: string, status: string) =>
        counts.find((c) => c.runId === runId && c.status === status)?._count
          ._all ?? 0;
      return scheduleRunListSchema.parse({
        items: runs.map((r) => ({
          id: r.id,
          from: dateOnly(r.periodFrom),
          to: dateOnly(r.periodTo),
          isTest: r.isTest,
          status: r.status,
          // A test goes to the person who asked, outside the recipient list.
          sent: r.isTest ? (r.status === 'sent' ? 1 : 0) : count(r.id, 'sent'),
          skipped: count(r.id, 'skipped'),
          failed: r.isTest
            ? r.status === 'failed'
              ? 1
              : 0
            : count(r.id, 'failed'),
          error: r.error,
          createdAt: r.createdAt.toISOString(),
          finishedAt: r.finishedAt?.toISOString() ?? null,
        })),
      });
    });
  }

  /** Sends the latest period now, to the admin who asked only. */
  async testSend(who: AuthIdentity, scheduleId: unknown) {
    const { run, schedule, email } = await this.db.$transaction(async (tx) => {
      const { permissions, isAdmin } = await this.manager(tx, who);
      const row = await this.schedule(tx, scheduleId);
      this.reportAllowed(row.report, permissions);
      if (!isAdmin)
        throw new ForbiddenException(
          'Only admins receive reports. Ask an admin to send a test.',
        );
      // Each test builds the files on the spot: a few a minute is plenty.
      if (
        (await tx.reportRun.count({
          where: {
            requestedById: who.user.id,
            isTest: true,
            createdAt: { gt: new Date(Date.now() - 60_000) },
          },
        })) >= 3
      )
        throw new HttpException(
          'You’ve sent a few tests just now. Wait a minute and try again.',
          429,
        );
      const user = await tx.user.findUniqueOrThrow({
        where: { id: who.user.id },
        select: { emailCiphertext: true },
      });
      if (!user.emailCiphertext)
        throw formError('Your account has no email address.');
      const period = schedulePeriod(row.frequency as ScheduleFrequency);
      const created = await tx.reportRun.create({
        data: {
          scheduleId: row.id,
          runKey: 'test:' + randomUUID(),
          isTest: true,
          requestedById: who.user.id,
          periodFrom: new Date(period.from),
          periodTo: new Date(period.to),
          status: 'running',
          attempts: MAX_ATTEMPTS,
          lockedUntil: new Date(Date.now() + LOCK_MS),
        },
      });
      await this.audit(tx, who.user.id, 'report.schedule_test_sent', row.id, {
        runId: created.id,
      });
      return {
        run: created,
        schedule: row,
        email: decryptPii(Buffer.from(user.emailCiphertext), 'email'),
      };
    });
    let status: ScheduleRunStatus = 'sent';
    let error: string | null = null;
    try {
      const files = await this.render(schedule, run);
      await this.deliver(files, schedule, run, email, null, null);
    } catch (e) {
      status = 'failed';
      error = this.reason(e);
    }
    await this.db.reportRun.update({
      where: { id: run.id },
      data: { status, error, finishedAt: new Date() },
    });
    if (status === 'failed')
      throw formError(`The test didn’t send. ${error ?? ''}`.trim());
    return scheduleTestResultSchema.parse({ status, sentTo: email });
  }

  // -------------------------------------------------------- unsubscribe --

  unsubscribeToken(recipientId: string) {
    return `${recipientId}.${createHmac('sha256', this.unsubscribeKey)
      .update(`report-unsubscribe\n${recipientId}`)
      .digest('base64url')}`;
  }
  private recipientFromToken(token: unknown) {
    const parts =
      typeof token === 'string' && token.length < 200 ? token.split('.') : [];
    const recipientId = id.safeParse(parts[0]);
    if (
      parts.length !== 2 ||
      !recipientId.success ||
      !this.unsubscribeKey.length
    )
      throw new UnauthorizedException(
        'This link isn’t valid. Use the link in your latest report email.',
      );
    const expected = Buffer.from(this.unsubscribeToken(recipientId.data));
    const actual = Buffer.from(token as string);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException(
        'This link isn’t valid. Use the link in your latest report email.',
      );
    return recipientId.data;
  }
  /** What the link would stop, for the confirmation page. */
  async unsubscribeCheck(token: unknown) {
    const recipientId = this.recipientFromToken(token);
    const r = await this.db.reportScheduleRecipient.findUnique({
      where: { id: recipientId },
      include: { schedule: true },
    });
    if (!r?.emailCiphertext)
      throw new NotFoundException('We couldn’t find this report subscription.');
    return {
      title: scheduleTitle(
        r.schedule.report as ReportId,
        r.schedule.frequency as ScheduleFrequency,
      ),
      email:
        maskEmail(decryptPii(Buffer.from(r.emailCiphertext), 'email')) ??
        'your address',
      stopped: Boolean(r.removedAt) || r.schedule.status === 'deleted',
    };
  }
  async unsubscribe(token: unknown) {
    const recipientId = this.recipientFromToken(token);
    await this.db.$transaction(async (tx) => {
      const r = await tx.reportScheduleRecipient.findUnique({
        where: { id: recipientId },
      });
      if (!r?.emailCiphertext)
        throw new NotFoundException(
          'We couldn’t find this report subscription.',
        );
      if (r.removedAt) return;
      await tx.reportScheduleRecipient.update({
        where: { id: r.id },
        data: { removedAt: new Date(), removedReason: 'unsubscribed' },
      });
      await this.audit(tx, null, 'report.schedule_unsubscribed', r.scheduleId, {
        recipientId: r.id,
        email: maskEmail(decryptPii(Buffer.from(r.emailCiphertext), 'email')),
      });
    });
    return this.unsubscribeCheck(token);
  }

  // ------------------------------------------------------------ worker --

  /**
   * Queues the period for schedules that are due, then sends up to two runs.
   * Safe to run often and from more than one worker.
   */
  async run(now = new Date()) {
    const queued = await this.queueDue(now);
    await this.giveUpStale();
    const claimed = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE report_runs SET status = 'running', attempts = attempts + 1,
        locked_until = now() + make_interval(secs => ${LOCK_MS / 1000}::int)
      WHERE id IN (
        SELECT id FROM report_runs
        WHERE is_test = false AND attempts < ${MAX_ATTEMPTS}
          AND (status = 'queued' OR (status = 'running' AND locked_until < now()))
        ORDER BY created_at, id
        LIMIT ${RUNS_PER_TICK}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    const outcomes: string[] = [];
    for (const { id: runId } of claimed) {
      const run = await this.db.reportRun.findUnique({ where: { id: runId } });
      if (run) outcomes.push(await this.send(run));
    }
    return { queued, sent: outcomes };
  }

  private async queueDue(now: Date) {
    return this.db.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM report_schedules
        WHERE status = 'active' AND next_run_at <= ${now}
        ORDER BY next_run_at, id
        LIMIT ${SCHEDULES_PER_TICK}
        FOR UPDATE SKIP LOCKED`;
      let count = 0;
      for (const { id: scheduleId } of due) {
        const s = await tx.reportSchedule.findUniqueOrThrow({
          where: { id: scheduleId },
        });
        const timing = {
          frequency: s.frequency as ScheduleFrequency,
          sendHour: s.sendHour,
          weekday: s.weekday,
          monthDay: s.monthDay,
        };
        // The latest whole period, even when the worker was down a while.
        const period = schedulePeriod(timing.frequency, now);
        const created = await tx.reportRun.createMany({
          data: [
            {
              scheduleId: s.id,
              runKey: `period:${period.from}..${period.to}`,
              periodFrom: new Date(period.from),
              periodTo: new Date(period.to),
            },
          ],
          skipDuplicates: true,
        });
        count += created.count;
        await tx.reportSchedule.update({
          where: { id: s.id },
          data: { nextRunAt: nextRunAt(timing, now) },
        });
      }
      return count;
    });
  }

  /** Runs that crashed on their last attempt: fail them clearly. */
  private async giveUpStale() {
    const stale = await this.db.reportRun.findMany({
      // Test sends run once (attempts = 3) and settle here if they crashed.
      where: {
        status: 'running',
        attempts: { gte: MAX_ATTEMPTS },
        lockedUntil: { lt: new Date() },
      },
      take: 20,
    });
    for (const run of stale)
      await this.finish(run, 'The report took too long to send.', true);
  }

  private async send(run: Run): Promise<string> {
    const heartbeat = setInterval(() => {
      void this.db.reportRun
        .updateMany({
          where: { id: run.id, status: 'running', attempts: run.attempts },
          data: { lockedUntil: new Date(Date.now() + LOCK_MS) },
        })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
      const schedule = await this.db.reportSchedule.findUniqueOrThrow({
        where: { id: run.scheduleId },
      });
      if (schedule.status !== 'active')
        return this.finish(
          run,
          schedule.status === 'deleted'
            ? 'The schedule was deleted.'
            : 'The schedule was paused.',
          false,
        );
      // The owner must still be able to schedule this report.
      const owner = await staffAccess(this.db, schedule.createdById).catch(
        () => null,
      );
      if (
        !owner ||
        !owner.permissions.includes('reports.manage') ||
        !canOpenReport(schedule.report as ReportId, owner.permissions)
      ) {
        await this.pauseForOwner(schedule);
        return this.finish(
          run,
          'Paused: the person who set this up can no longer schedule it.',
          false,
        );
      }
      const files = await this.render(schedule, run);
      const recipients = await this.db.reportScheduleRecipient.findMany({
        where: { scheduleId: schedule.id, removedAt: null },
        include: {
          user: {
            select: {
              role: true,
              status: true,
              archivedAt: true,
              emailCiphertext: true,
            },
          },
          deliveries: { where: { runId: run.id } },
        },
        orderBy: { createdAt: 'asc' },
      });
      let retry = false;
      for (const r of recipients) {
        if (r.deliveries.length) continue;
        // Paused or deleted part-way through: stop before the next person.
        const live = await this.db.reportSchedule.findUnique({
          where: { id: schedule.id },
          select: { status: true },
        });
        if (live?.status !== 'active')
          return this.finish(run, 'The schedule was paused.', false);
        let email: string | null = null;
        if (r.userId) {
          if (!r.user || !ReportScheduleService.isAdminAccount(r.user)) {
            await this.record(run, r, 'skipped', 'No longer an active admin');
            continue;
          }
          if (!r.user.emailCiphertext) {
            await this.record(run, r, 'skipped', 'No email address');
            continue;
          }
          email = decryptPii(Buffer.from(r.user.emailCiphertext), 'email');
        } else if (r.emailCiphertext)
          email = decryptPii(Buffer.from(r.emailCiphertext), 'email');
        if (!email) continue;
        // Claim this person for this period before sending; if the claim
        // exists already, another attempt has them.
        const claim = await this.db.reportRunDelivery.createMany({
          data: [{ runId: run.id, recipientId: r.id, status: 'sending' }],
          skipDuplicates: true,
        });
        if (!claim.count) continue;
        const where = {
          runId_recipientId: { runId: run.id, recipientId: r.id },
        };
        try {
          await this.deliver(
            files,
            schedule,
            run,
            email,
            r,
            r.userId ? null : this.unsubscribeUrl(r.id),
          );
        } catch (e) {
          const temporary = !(e instanceof EmailDeliveryError) || e.temporary;
          if (temporary && run.attempts < MAX_ATTEMPTS) {
            // Not sent: release the claim so the next attempt tries again.
            await this.db.reportRunDelivery.delete({ where });
            retry = true;
          } else
            await this.db.reportRunDelivery.update({
              where,
              data: {
                status: 'failed',
                reason: this.reason(e).slice(0, 120),
              },
            });
          continue;
        }
        // Sent. If this write fails the claim stays, so no second email.
        await this.db.reportRunDelivery
          .update({ where, data: { status: 'sent', sentAt: new Date() } })
          .catch(() => undefined);
      }
      if (retry) return this.later(run, 'Some emails didn’t send yet.');
      return this.finish(run, null, false);
    } catch (e) {
      const permanent =
        e instanceof HttpException &&
        e.getStatus() < 500 &&
        !(e instanceof TryAgain);
      if (!permanent && run.attempts < MAX_ATTEMPTS)
        return this.later(run, this.reason(e));
      return this.finish(run, this.reason(e), true);
    } finally {
      clearInterval(heartbeat);
    }
  }

  private unsubscribeUrl(recipientId: string) {
    // The token is in the fragment, so it never reaches server logs.
    const url = new URL('/report-unsubscribe', staffOrigin());
    url.hash = this.unsubscribeToken(recipientId);
    return url.href;
  }

  private async record(
    run: Run,
    r: Recipient,
    status: 'sent' | 'skipped' | 'failed',
    reason: string | null,
  ) {
    await this.db.reportRunDelivery.createMany({
      data: [{ runId: run.id, recipientId: r.id, status, reason }],
      skipDuplicates: true,
    });
  }

  private async later(run: Run, message: string) {
    await this.db.reportRun.updateMany({
      where: { id: run.id, status: 'running', attempts: run.attempts },
      data: {
        status: 'queued',
        lockedUntil: null,
        error: message.slice(0, 240),
      },
    });
    return 'retry';
  }

  /** Settles a run from its deliveries and tells the owner if it fell short. */
  private async finish(run: Run, error: string | null, failed: boolean) {
    // A claim left by a crash: the email may or may not have gone. It is
    // never sent again; it shows as not confirmed.
    await this.db.reportRunDelivery.updateMany({
      where: { runId: run.id, status: 'sending' },
      data: { status: 'failed', reason: 'Not confirmed by the email service' },
    });
    const counts = await this.db.reportRunDelivery.groupBy({
      by: ['status'],
      where: { runId: run.id },
      _count: { _all: true },
    });
    const n = (s: string) =>
      counts.find((c) => c.status === s)?._count._all ?? 0;
    const sent = n('sent');
    const status: ScheduleRunStatus =
      failed || sent === 0
        ? 'failed'
        : n('failed') > 0
          ? 'partly_sent'
          : 'sent';
    const message =
      error ??
      (status === 'failed'
        ? 'No one could receive this report.'
        : status === 'partly_sent'
          ? `${n('failed')} email${n('failed') === 1 ? '' : 's'} didn’t send.`
          : null);
    await this.db.$transaction(async (tx) => {
      const updated = await tx.reportRun.updateMany({
        where: {
          id: run.id,
          attempts: run.attempts,
          status: { in: ['running', 'queued'] },
        },
        data: {
          status,
          error: message?.slice(0, 240) ?? null,
          lockedUntil: null,
          finishedAt: new Date(),
        },
      });
      if (updated.count !== 1) return;
      const schedule = await tx.reportSchedule.update({
        where: { id: run.scheduleId },
        data: {
          lastRunAt: new Date(),
          lastStatus: status === 'sent' ? 'sent' : status,
        },
      });
      await this.audit(tx, null, 'report.schedule_sent', schedule.id, {
        runId: run.id,
        period: `${dateOnly(run.periodFrom)}..${dateOnly(run.periodTo)}`,
        status,
        sent,
        skipped: n('skipped'),
        failed: n('failed'),
      });
      if (status !== 'sent')
        await this.notice(
          tx,
          schedule,
          `report-run:${run.id}:${status}`,
          `${scheduleTitle(schedule.report as ReportId, schedule.frequency as ScheduleFrequency)} ${status === 'failed' ? 'didn’t send' : 'only partly sent'}`,
          `${message ?? ''} See its history in Reports.`.trim(),
        );
    });
    return status;
  }

  private async pauseForOwner(schedule: Schedule) {
    await this.db.$transaction(async (tx) => {
      const updated = await tx.reportSchedule.updateMany({
        where: { id: schedule.id, status: 'active' },
        data: {
          status: 'paused',
          pausedReason:
            'The person who set this up can no longer schedule this report.',
          updatedAt: new Date(),
        },
      });
      if (!updated.count) return;
      await this.audit(tx, null, 'report.schedule_paused', schedule.id, {
        reason: 'owner_access',
      });
    });
  }

  private async notice(
    tx: Tx,
    schedule: Schedule,
    reference: string,
    title: string,
    description: string,
  ) {
    const owner = await tx.user.findUnique({
      where: { id: schedule.createdById },
      select: { status: true, archivedAt: true },
    });
    if (!owner || owner.status !== 'active' || owner.archivedAt) return;
    await tx.notification.createMany({
      data: [
        {
          reference,
          userId: schedule.createdById,
          channel: 'in_app',
          status: 'sent',
          sentAt: new Date(),
          template: 'staff-activity-v1',
          staffPermission: 'reports.manage',
          payloadCiphertext: encryptPii(
            JSON.stringify({
              emailCiphertext: null,
              message: {
                title: title.slice(0, 200),
                description: description.slice(0, 300),
                href: '/reports/schedules',
              },
              deliveryMode: staffEmailMode(),
            }),
            'notification',
          ),
        },
      ],
      skipDuplicates: true,
    });
  }

  // ------------------------------------------------------ files and mail --

  private async render(schedule: Schedule, run: Run) {
    const frequency = schedule.frequency as ScheduleFrequency;
    const report = schedule.report as ReportId;
    const period = {
      from: dateOnly(run.periodFrom),
      to: dateOnly(run.periodTo),
    };
    const query = scheduleReportQuery(
      frequency,
      scheduleQuerySchema.parse(schedule.query),
      period,
    );
    const owner = await this.db.user.findUnique({
      where: { id: schedule.createdById },
      select: { name: true },
    });
    const data = await this.reports.reportFor(
      schedule.createdById,
      report,
      query,
    );
    if (data.status !== 'ready')
      throw new TryAgain('The report figures are still being prepared.');
    const company = await this.db.companyDetails.findUnique({
      where: { id: 1 },
    });
    const meta = {
      company: companyDetailsSchema.parse({
        name: 'GiddyDeal',
        ...((company?.details ?? {}) as object),
      }).name,
      generatedBy: owner?.name ?? 'GiddyDeal staff',
      generatedAt: new Date(),
    };
    const stem = `${exportFileStem(reportDescriptions[report].name + ' report')}-${period.from}-to-${period.to}`;
    const attachments: EmailAttachment[] = [];
    const tooBig: string[] = [];
    let total = 0;
    for (const format of schedule.formats as ScheduleFormat[]) {
      const content =
        format === 'pdf'
          ? await reportPdf(data, meta)
          : await reportXlsx(data, meta);
      const filename = `${stem}.${format}`;
      if (total + content.length > SCHEDULE_MAX_ATTACHMENT_BYTES) {
        tooBig.push(`The ${FORMAT_LABEL[format]} file`);
        continue;
      }
      total += content.length;
      attachments.push({
        filename,
        content,
        contentType: CONTENT_TYPE[format],
      });
    }
    return {
      title: scheduleTitle(report, frequency),
      period: describeRange(period.from, period.to),
      description: data.description,
      kpis: kpiSummary(data).slice(0, 4),
      attachments,
      tooBig,
      reportPath: reportPath(report, query),
    };
  }

  private async deliver(
    files: Awaited<ReturnType<ReportScheduleService['render']>>,
    schedule: Schedule,
    run: Run,
    email: string,
    recipient: Recipient | null,
    unsubscribeUrl: string | null,
  ) {
    const mail = this.mail;
    if (!mail) throw new TryAgain('Email is not set up.');
    const message = reportEmail({
      ...files,
      // Only admins get the staff link; added addresses get the stop link.
      reportPath: unsubscribeUrl ? null : files.reportPath,
      unsubscribeUrl,
      isTest: run.isTest,
    });
    await mail.send(
      email,
      message,
      `report-run:${run.id}:${recipient?.id ?? 'test'}`,
      { tag: 'report-' + schedule.report },
    );
  }

  private reason(e: unknown) {
    if (e instanceof TryAgain) return e.message;
    if (e instanceof HttpException) {
      const body = e.getResponse() as { message?: unknown };
      return String(body.message ?? e.message);
    }
    if (e instanceof EmailDeliveryError)
      return e.temporary
        ? 'The email service didn’t answer.'
        : 'The email service refused this address.';
    return 'Something went wrong sending this report.';
  }
}
