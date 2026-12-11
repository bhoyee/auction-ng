import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import {
  CUSTOM_PREVIEW_ROWS,
  EXPORT_KEEP_DAYS,
  canOpenReport,
  canUseDataset,
  companyDetailsSchema,
  customExportSpecSchema,
  datasetById,
  datasetCatalogueSchema,
  datasetColumnsFor,
  datasetPreviewSchema,
  datasets,
  exportFileStem,
  exportJobListSchema,
  exportJobSchema,
  exportLinkSchema,
  exportRequestSchema,
  reportDescriptions,
  reportExportSpecSchema,
  reportExportTitle,
  reportPermission,
  type CustomExportSpec,
  type ExportFormat,
  type ReportExportSpec,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../../auth/auth-service';
import { staffAccess } from '../../auth/staff-access';
import type { ImageStore } from '../../catalogue/image-store';
import { Prisma } from '../../generated/prisma/client';
import { parseInput, type Tx } from '../../lot-setup/lot-setup-base';
import { encryptPii } from '../../security/pii';
import type { StaffAdminService } from '../../staff-admin/staff-admin-service';
import { staffEmailMode } from '../../staff-admin/staff-activity-service';
import type { ReportService } from '../report-service';
import {
  customPreview,
  planCustomExport,
  writeCustomFile,
} from './custom-export';
import {
  reportCsv,
  reportPdf,
  reportXlsx,
  type ExportMeta,
} from './render-report';

type Job = Prisma.ReportExportJobGetPayload<object>;
const customId = z.uuid();
const MAX_ATTEMPTS = 3;
const LINK_SECONDS = 300;
const JOBS_PER_RUN = 2;
/** A claim lapses after this long without a heartbeat (a crashed worker). */
const LOCK_MS = 15 * 60_000;
const HEARTBEAT_MS = 60_000;
/** Two identical requests raced; the loser re-reads the winner's job. */
class SameRequestRace extends Error {}
const CONTENT_TYPE: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
};

/** Exports with signed downloads (Reports part 3, 2026-12-11). */
export class ReportExportService {
  private readonly signingKey: Buffer;
  /** Tests lower the custom export cap. */
  maxCustomRows: number | undefined;

  constructor(
    private readonly staff: StaffAdminService,
    private readonly reports: ReportService,
    private readonly files?: ImageStore,
  ) {
    const configured = process.env.REPORT_EXPORT_SIGNING_KEY;
    const maintenance = process.env.BID_MAINTENANCE_TOKEN;
    if (configured && configured.length >= 32)
      this.signingKey = Buffer.from(configured);
    else if (maintenance && maintenance.length >= 32)
      // A separate key derived from the private maintenance token, so a
      // deploy needs no new setting.
      this.signingKey = createHmac('sha256', maintenance)
        .update('giddydeal report export links v1')
        .digest();
    else if (process.env.NODE_ENV === 'production')
      // Without a key no link can be checked; downloads stay off.
      this.signingKey = Buffer.alloc(0);
    else this.signingKey = randomBytes(32);
  }
  private get db() {
    return this.staff.ledger.db;
  }

  // ------------------------------------------------------------ access --

  /** Whether this person may still have the file, with today's permissions. */
  private allowed(
    job: Pick<Job, 'kind' | 'spec' | 'madeWith'>,
    permissions: readonly string[],
  ) {
    // The file's content depended on these (full names, expenses, unmasked
    // phones), so losing any of them since means losing the file.
    if (!job.madeWith.every((p) => permissions.includes(p))) return false;
    if (job.kind === 'report') {
      const spec = reportExportSpecSchema.safeParse(job.spec);
      return spec.success && canOpenReport(spec.data.report, permissions);
    }
    const spec = customExportSpecSchema.safeParse(job.spec);
    if (!spec.success || !permissions.includes('reports.manage')) return false;
    const dataset = datasetById(spec.data.dataset);
    if (!canUseDataset(dataset, permissions)) return false;
    const visible = new Set(
      datasetColumnsFor(dataset, permissions).map((c) => c.key),
    );
    return spec.data.columns.every((c) => visible.has(c));
  }
  private async lister(tx: Tx, who: AuthIdentity) {
    const { permissions } = await staffAccess(tx, who.user.id);
    const permission = permissions.includes('reports.manage')
      ? 'reports.manage'
      : (['reports.view', 'finance.read', 'support.lead'] as const).find((p) =>
          permissions.includes(p),
        );
    if (!permission)
      throw new ForbiddenException(
        'Your account does not have permission to use reports. Ask an admin for access.',
      );
    await this.staff.actor(tx, who, permission);
    return permissions as string[];
  }

  private view(job: Job) {
    return exportJobSchema.parse({
      id: job.id,
      kind: job.kind,
      format: job.format,
      title: job.title,
      status: job.status,
      rowCount: job.rowCount,
      byteSize: job.byteSize,
      truncated: job.truncated,
      fileName: job.status === 'ready' ? job.fileName : null,
      error: job.error,
      expiresAt: job.expiresAt?.toISOString() ?? null,
      createdAt: job.createdAt.toISOString(),
      finishedAt: job.finishedAt?.toISOString() ?? null,
    });
  }

  // ----------------------------------------------------------- staff API --

  async create(who: AuthIdentity, input: unknown) {
    try {
      return await this.createOnce(who, input);
    } catch (error) {
      // The same request arrived twice at once: the other one made the job.
      if (error instanceof SameRequestRace) return this.createOnce(who, input);
      throw error;
    }
  }
  private async createOnce(who: AuthIdentity, input: unknown) {
    const v = parseInput(exportRequestSchema, input);
    const result = await this.db.$transaction(async (tx) => {
      const prior = await tx.reportExportJob.findUnique({
        where: {
          requestedById_idempotencyKey: {
            requestedById: who.user.id,
            idempotencyKey: v.idempotencyKey,
          },
        },
      });
      const { permissions } = await staffAccess(tx, who.user.id);
      let spec: ReportExportSpec | CustomExportSpec;
      let title: string;
      if (v.kind === 'report') {
        if (!canOpenReport(v.report, permissions))
          throw new ForbiddenException(
            'Your account does not have permission to export this report. Ask an admin for access.',
          );
        await this.staff.actor(tx, who, reportPermission[v.report] as never);
        spec = { report: v.report, query: v.query, table: v.table };
        title = reportExportTitle(
          reportDescriptions[v.report].name + ' report',
          v.format,
        );
      } else {
        const plan = planCustomExport(v.spec, permissions);
        await this.staff.actor(tx, who, 'reports.manage');
        spec = v.spec;
        title = reportExportTitle(
          `${plan.dataset.label} ${v.spec.from} to ${v.spec.to}`,
          v.format,
        );
      }
      if (prior) {
        if (prior.kind !== v.kind || prior.format !== v.format)
          throw new BadRequestException(
            'That request was already used for a different export. Try again.',
          );
        return { job: prior, created: false };
      }
      const job = await tx.reportExportJob
        .create({
          data: {
            requestedById: who.user.id,
            idempotencyKey: v.idempotencyKey,
            kind: v.kind,
            format: v.format,
            title,
            spec: spec as Prisma.InputJsonValue,
          },
        })
        .catch((error: unknown) => {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          )
            throw new SameRequestRace();
          throw error;
        });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'report.export_requested',
          entityType: 'report_export',
          entityId: job.id,
          afterCiphertext: encryptPii(
            JSON.stringify({ kind: v.kind, format: v.format, spec }),
            'audit',
          ),
        },
      });
      return { job, created: true };
    });
    return this.view(result.job);
  }

  async list(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.lister(tx, who);
      const jobs = await tx.reportExportJob.findMany({
        where: { requestedById: who.user.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
      });
      return exportJobListSchema.parse({
        items: jobs.map((j) => this.view(j)),
      });
    });
  }

  async get(who: AuthIdentity, id: unknown) {
    const jobId = parseInput(customId, id);
    return this.db.$transaction(async (tx) => {
      await this.lister(tx, who);
      const job = await tx.reportExportJob.findFirst({
        where: { id: jobId, requestedById: who.user.id },
      });
      if (!job) throw new NotFoundException('We couldn’t find that export.');
      return this.view(job);
    });
  }

  /** A five-minute download link for the person who asked for the file. */
  async link(who: AuthIdentity, id: unknown) {
    const jobId = parseInput(customId, id);
    if (!this.signingKey.length)
      throw new ServiceUnavailableException(
        'Downloads are not set up yet. Ask an admin to add the export signing key.',
      );
    return this.db.$transaction(async (tx) => {
      const permissions = await this.lister(tx, who);
      const job = await tx.reportExportJob.findFirst({
        where: { id: jobId, requestedById: who.user.id },
      });
      if (!job) throw new NotFoundException('We couldn’t find that export.');
      this.ready(job);
      if (!this.allowed(job, permissions))
        throw new ForbiddenException(
          'Your access has changed, so this file is no longer available to you.',
        );
      const exp = Math.floor(Date.now() / 1000) + LINK_SECONDS;
      const query = new URLSearchParams({
        exp: String(exp),
        sig: this.sign(job.id, job.requestedById, exp),
      });
      return exportLinkSchema.parse({
        url: `/report-exports/${job.id}/file?${query}`,
        expiresAt: new Date(exp * 1000).toISOString(),
      });
    });
  }

  private ready(job: Job) {
    if (
      job.status === 'expired' ||
      (job.expiresAt && job.expiresAt <= new Date())
    )
      throw new GoneException(
        `Export files are kept for ${EXPORT_KEEP_DAYS} days. Make a new one.`,
      );
    if (job.status !== 'ready' || !job.fileKey || !job.fileName)
      throw new BadRequestException('This file isn’t ready yet.');
  }
  private sign(id: string, userId: string, exp: number) {
    return createHmac('sha256', this.signingKey)
      .update(`report-export\n${id}\n${userId}\n${exp}`)
      .digest('base64url');
  }

  /**
   * The file behind a signed link. The link names the job; the signature
   * binds it to the person who asked and to the expiry, and their access is
   * checked again before anything is sent.
   */
  async file(
    id: unknown,
    exp: unknown,
    sig: unknown,
  ): Promise<{
    body: Readable;
    size: number;
    fileName: string;
    contentType: string;
  }> {
    const jobId = customId.safeParse(id);
    const expiry =
      typeof exp === 'string' && /^\d{1,12}$/.test(exp) ? Number(exp) : NaN;
    if (
      !jobId.success ||
      !Number.isSafeInteger(expiry) ||
      typeof sig !== 'string' ||
      sig.length > 100 ||
      !this.signingKey.length
    )
      throw new UnauthorizedException(
        'This download link isn’t valid. Open it again from Reports.',
      );
    if (expiry < Math.floor(Date.now() / 1000))
      throw new UnauthorizedException(
        'This download link has expired. Open it again from Reports.',
      );
    if (!this.files?.openPrivate)
      throw new ServiceUnavailableException('File storage is not set up.');
    const job = await this.db.reportExportJob.findUnique({
      where: { id: jobId.data },
    });
    const expected = Buffer.from(
      job ? this.sign(job.id, job.requestedById, expiry) : 'x',
    );
    const actual = Buffer.from(sig);
    if (
      !job ||
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    )
      throw new UnauthorizedException(
        'This download link isn’t valid. Open it again from Reports.',
      );
    this.ready(job);
    const { permissions } = await staffAccess(this.db, job.requestedById).catch(
      () => ({ permissions: [] as string[] }),
    );
    if (!this.allowed(job, permissions))
      throw new ForbiddenException(
        'Your access has changed, so this file is no longer available to you.',
      );
    await this.db.auditLog.create({
      data: {
        actorId: job.requestedById,
        action: 'report.export_downloaded',
        entityType: 'report_export',
        entityId: job.id,
        afterCiphertext: encryptPii(
          JSON.stringify({ fileName: job.fileName, bytes: job.byteSize }),
          'audit',
        ),
      },
    });
    const file = await this.files.openPrivate(job.fileKey as string);
    return {
      body: file.body,
      size: file.size,
      fileName: job.fileName as string,
      contentType: CONTENT_TYPE[job.format as ExportFormat],
    };
  }

  // ---------------------------------------------------- custom builder --

  async catalogue(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const { permissions } = await staffAccess(tx, who.user.id);
      if (!permissions.includes('reports.manage'))
        throw new ForbiddenException(
          'Your account can’t build exports. Ask an admin for access.',
        );
      await this.staff.actor(tx, who, 'reports.manage');
      const [locations, categories] = await Promise.all([
        tx.location.findMany({
          where: { archivedAt: null },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        tx.category.findMany({
          where: { archivedAt: null },
          select: { id: true, name: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          take: 500,
        }),
      ]);
      return datasetCatalogueSchema.parse({
        datasets: datasets
          .filter((d) => canUseDataset(d, permissions))
          .map((d) => ({
            id: d.id,
            label: d.label,
            blurb: d.blurb,
            dateLabel: d.dateLabel,
            filters: [...d.filters],
            statuses: [...(d.statuses ?? [])],
            columns: datasetColumnsFor(d, permissions),
          })),
        locations,
        categories,
        maxRows: this.maxCustomRows ?? 1_000_000,
      });
    });
  }

  async preview(who: AuthIdentity, input: unknown) {
    const spec = parseInput(customExportSpecSchema, input);
    return this.db.$transaction(
      async (tx) => {
        const { permissions } = await staffAccess(tx, who.user.id);
        const plan = planCustomExport(spec, permissions);
        await this.staff.actor(tx, who, 'reports.manage');
        const { rows, more } = await customPreview(
          tx,
          spec,
          plan,
          CUSTOM_PREVIEW_ROWS,
        );
        return datasetPreviewSchema.parse({
          columns: plan.columns,
          rows,
          more,
        });
      },
      { isolationLevel: 'RepeatableRead', timeout: 20000 },
    );
  }

  // ------------------------------------------------------------ worker --

  /**
   * Makes up to two queued files, then removes expired ones. Safe to run
   * often and from more than one worker: jobs are claimed with SKIP LOCKED,
   * and a crashed run's job is picked up again once its lock lapses.
   */
  async run() {
    await this.giveUpStale();
    const claimed = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE report_export_jobs SET status = 'running', attempts = attempts + 1,
        locked_until = now() + make_interval(secs => ${LOCK_MS / 1000}::int)
      WHERE id IN (
        SELECT id FROM report_export_jobs
        WHERE attempts < ${MAX_ATTEMPTS}
          AND (status = 'queued' OR (status = 'running' AND locked_until < now()))
        ORDER BY created_at, id
        LIMIT ${JOBS_PER_RUN}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    let made = 0;
    let failed = 0;
    for (const { id } of claimed) {
      const job = await this.db.reportExportJob.findUnique({ where: { id } });
      if (!job) continue;
      if (await this.make(job)) made++;
      else failed++;
    }
    const expired = await this.expire();
    return { made, failed, expired };
  }

  /** Jobs that crashed on their last attempt: fail them clearly. */
  private async giveUpStale() {
    const stale = await this.db.reportExportJob.findMany({
      where: {
        status: 'running',
        attempts: { gte: MAX_ATTEMPTS },
        lockedUntil: { lt: new Date() },
      },
      take: 20,
    });
    for (const job of stale)
      await this.fail(
        job,
        'The file took too long to make. Try a shorter period or fewer columns.',
      );
  }

  private async make(job: Job) {
    const temp = path.join(
      tmpdir(),
      `giddydeal-export-${job.id}-${randomUUID()}`,
    );
    // Each attempt writes its own key, so a slow earlier attempt can never
    // overwrite the file a later one marked ready.
    const key = `report-exports/${job.id}-${job.attempts}.${job.format}`;
    let written = false;
    // Keep the claim alive while a big file is being made, so another
    // worker doesn't take the job over halfway through.
    const heartbeat = setInterval(() => {
      void this.db.reportExportJob
        .updateMany({
          where: { id: job.id, status: 'running', attempts: job.attempts },
          data: { lockedUntil: new Date(Date.now() + LOCK_MS) },
        })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
      if (!this.files?.writePrivate || !this.files.writePrivateFile)
        throw new ServiceUnavailableException('File storage is not set up.');
      const user = await this.db.user.findUnique({
        where: { id: job.requestedById },
        select: { name: true },
      });
      const company = await this.db.companyDetails.findUnique({
        where: { id: 1 },
      });
      const meta: ExportMeta = {
        company: companyDetailsSchema.parse({
          name: 'GiddyDeal',
          ...((company?.details ?? {}) as object),
        }).name,
        generatedBy: user?.name ?? 'GiddyDeal staff',
        generatedAt: new Date(),
      };
      const format = job.format as ExportFormat;
      const { permissions: madeWith } = await staffAccess(
        this.db,
        job.requestedById,
      );
      let fileName: string;
      let size: number;
      let rows: number | null = null;
      let truncated = false;
      if (job.kind === 'report') {
        const spec = reportExportSpecSchema.parse(job.spec);
        const report = await this.reports.reportFor(
          job.requestedById,
          spec.report,
          spec.query,
        );
        const range = `${report.range.from}-to-${report.range.to}`;
        let body: Buffer;
        let stem = reportDescriptions[spec.report].name + ' report';
        if (format === 'xlsx') body = await reportXlsx(report, meta);
        else if (format === 'pdf') body = await reportPdf(report, meta);
        else {
          const csv = reportCsv(report, spec.table ?? '');
          if (!csv)
            throw new BadRequestException(
              'That table isn’t in this report any more. Pick another and try again.',
            );
          stem += ' ' + csv.title;
          body = Buffer.from(csv.csv, 'utf8');
        }
        fileName = `${exportFileStem(stem)}-${range}.${format}`;
        written = true;
        await this.files.writePrivate(key, body);
        size = body.length;
      } else {
        const spec = customExportSpecSchema.parse(job.spec);
        const plan = planCustomExport(spec, madeWith);
        const result = await writeCustomFile(
          this.db,
          spec,
          plan,
          format === 'csv' ? 'csv' : 'xlsx',
          temp,
          this.maxCustomRows,
        );
        size = (await stat(temp)).size;
        written = true;
        await this.files.writePrivateFile(key, temp);
        rows = result.count;
        truncated = result.truncated;
        fileName = `${exportFileStem(plan.dataset.label)}-${spec.from}-to-${spec.to}.${format}`;
      }
      const expiresAt = new Date(Date.now() + EXPORT_KEEP_DAYS * 86_400_000);
      const done = await this.db.$transaction(async (tx) => {
        const updated = await tx.reportExportJob.updateMany({
          where: { id: job.id, status: 'running', attempts: job.attempts },
          data: {
            status: 'ready',
            fileKey: key,
            fileName,
            byteSize: size,
            rowCount: rows,
            truncated,
            madeWith: [...madeWith].sort(),
            error: null,
            lockedUntil: null,
            finishedAt: new Date(),
            expiresAt,
          },
        });
        if (updated.count !== 1) return false;
        await this.notice(tx, job, 'ready', fileName);
        return true;
      });
      if (!done) await this.discard(key);
      return done;
    } catch (error) {
      if (written) await this.discard(key);
      const message =
        error instanceof HttpException
          ? String(
              (error.getResponse() as { message?: unknown }).message ??
                error.message,
            )
          : 'Something went wrong making this file.';
      // Lost access or a bad request won't fix itself: stop now.
      const final =
        job.attempts >= MAX_ATTEMPTS ||
        (error instanceof HttpException && error.getStatus() < 500);
      if (final) await this.fail(job, message);
      else
        await this.db.reportExportJob.updateMany({
          where: { id: job.id, status: 'running', attempts: job.attempts },
          data: {
            status: 'queued',
            lockedUntil: null,
            error: message.slice(0, 240),
          },
        });
      return false;
    } finally {
      clearInterval(heartbeat);
      await rm(temp, { force: true });
    }
  }

  /** Removes a file no job points at, so personal data isn't left behind. */
  private async discard(key: string) {
    await this.files?.deletePrivate?.(key).catch(() => undefined);
  }

  private async fail(job: Job, message: string) {
    await this.db.$transaction(async (tx) => {
      const updated = await tx.reportExportJob.updateMany({
        where: {
          id: job.id,
          attempts: job.attempts,
          status: { in: ['running', 'queued'] },
        },
        data: {
          status: 'failed',
          error: message.slice(0, 240),
          lockedUntil: null,
          finishedAt: new Date(),
        },
      });
      if (updated.count === 1) await this.notice(tx, job, 'failed', message);
    });
  }

  /** One bell notice per outcome, in the portal only (no email). */
  private async notice(
    tx: Tx,
    job: Job,
    outcome: 'ready' | 'failed',
    detail: string,
  ) {
    const report =
      job.kind === 'report' ? reportExportSpecSchema.safeParse(job.spec) : null;
    await tx.notification.createMany({
      data: [
        {
          reference: `report-export:${job.id}:${outcome}`,
          userId: job.requestedById,
          channel: 'in_app',
          status: 'sent',
          sentAt: new Date(),
          template: 'staff-activity-v1',
          staffPermission: report?.success
            ? reportPermission[report.data.report]
            : 'reports.manage',
          payloadCiphertext: encryptPii(
            JSON.stringify({
              emailCiphertext: null,
              message: {
                title:
                  outcome === 'ready'
                    ? `Your export is ready: ${job.title}`.slice(0, 200)
                    : `Your export didn’t finish: ${job.title}`.slice(0, 200),
                description: (outcome === 'ready'
                  ? `Download ${detail} from Reports within ${EXPORT_KEEP_DAYS} days.`
                  : `${detail} You can try again from Reports.`
                ).slice(0, 300),
                href: '/?section=reports',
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

  /** Deletes files older than seven days; the job row stays as history. */
  private async expire() {
    const due = await this.db.reportExportJob.findMany({
      where: { status: 'ready', expiresAt: { lte: new Date() } },
      take: 50,
      orderBy: { expiresAt: 'asc' },
    });
    let count = 0;
    for (const job of due) {
      if (job.fileKey && this.files?.deletePrivate)
        await this.files.deletePrivate(job.fileKey);
      const updated = await this.db.reportExportJob.updateMany({
        where: { id: job.id, status: 'ready' },
        data: { status: 'expired', fileKey: null },
      });
      count += updated.count;
    }
    return count;
  }
}
