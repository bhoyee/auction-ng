import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  mobileLogDetailSchema,
  mobileLogIdSchema,
  mobileLogPageSchema,
  mobileLogQuerySchema,
  scrubText,
  scrubUrl,
  type MobileLogDetail,
  type MobileLogEntry,
  type MobileLogPage,
} from '@auction-ng/shared';

// Engineering › Mobile logs (2026-12-15). Reads the app's project in Sentry
// with a read-only token that never leaves this server. The person behind a
// report (id, address, place) is never passed on.
const CACHE_MS = 60_000;
const CACHE_MAX = 100;
const TIMEOUT_MS = 8_000;
const PAGE_SIZE = 25;

export type MobileLogsEnv = Partial<
  Record<
    | 'SENTRY_READ_TOKEN'
    | 'SENTRY_ORG'
    | 'SENTRY_MOBILE_PROJECT'
    | 'SENTRY_API_URL',
    string
  >
>;
class Refused extends Error {}

const number = z.coerce.number().int().nonnegative().catch(0);
const moment = z.string().transform((v, ctx) => {
  const time = Date.parse(v);
  if (Number.isNaN(time)) {
    ctx.addIssue('Not a time.');
    return z.NEVER;
  }
  return new Date(time).toISOString();
});
const words = z.string().nullish().catch(null);
const issueSchema = z.object({
  id: mobileLogIdSchema,
  title: z.string(),
  culprit: words,
  status: z.string(),
  isUnhandled: z.boolean().nullish().catch(null),
  count: number,
  userCount: number,
  firstSeen: moment,
  lastSeen: moment,
  permalink: words,
  project: z.object({ slug: z.string() }),
});
type Issue = z.infer<typeof issueSchema>;
const frameSchema = z.object({
  function: words,
  filename: words,
  lineNo: z.number().int().nonnegative().nullish().catch(null),
  inApp: z.boolean().nullish().catch(null),
});
const eventSchema = z.object({
  dateCreated: moment.nullish().catch(null),
  release: z.object({ version: words }).nullish().catch(null),
  contexts: z
    .object({
      device: z
        .object({ manufacturer: words, brand: words, model: words })
        .nullish()
        .catch(null),
      os: z.object({ name: words, version: words }).nullish().catch(null),
      app: z.object({ app_version: words }).nullish().catch(null),
    })
    .nullish()
    .catch(null),
  entries: z.array(z.unknown()).catch([]),
});
const exceptionSchema = z.object({
  type: z.literal('exception'),
  data: z.object({
    values: z.array(
      z.object({
        stacktrace: z
          .object({ frames: z.array(frameSchema).nullish() })
          .nullish()
          .catch(null),
      }),
    ),
  }),
});

const safe = (value: string | null | undefined) =>
  scrubText((value ?? '').trim()).slice(0, 300);
const safeOrNull = (...values: (string | null | undefined)[]) =>
  safe(values.filter(Boolean).join(' ')) || null;

function toEntry(issue: Issue): MobileLogEntry {
  return {
    id: issue.id,
    title: safe(issue.title) || 'Unnamed error',
    place: safe(issue.culprit),
    status:
      issue.status === 'resolved' || issue.status === 'unresolved'
        ? issue.status
        : 'ignored',
    crash: issue.isUnhandled === true,
    count: issue.count,
    people: issue.userCount,
    firstAt: issue.firstSeen,
    lastAt: issue.lastSeen,
  };
}

/** "ng.giddydeal.app@1.2.0+12" → "1.2.0". */
export function appVersion(release: string | null | undefined) {
  if (!release) return null;
  return /@([^+@\s]{1,40})/.exec(release)?.[1] ?? null;
}

export function readEvent(input: unknown): MobileLogDetail['latest'] {
  const event = eventSchema.safeParse(input).data;
  if (!event) return null;
  const { device, os, app } = event.contexts ?? {};
  const exception = event.entries
    .map((e) => exceptionSchema.safeParse(e).data)
    .find((e) => !!e);
  const frames =
    exception?.data.values.filter((v) => v.stacktrace?.frames?.length).at(-1)
      ?.stacktrace?.frames ?? [];
  const maker = device?.manufacturer ?? device?.brand;
  return {
    at: event.dateCreated ?? null,
    appVersion: safeOrNull(
      app?.app_version ?? appVersion(event.release?.version),
    ),
    // Many models already start with the maker's name.
    phone: safeOrNull(
      maker && !device?.model?.toLowerCase().startsWith(maker.toLowerCase())
        ? maker
        : null,
      device?.model,
    ),
    system: safeOrNull(os?.name, os?.version),
    // Sentry lists the failing line last; people read it first.
    steps: frames
      .slice(-12)
      .reverse()
      .map((f) => ({
        where: safe(f.function) || 'Unknown step',
        file: scrubUrl(f.filename ?? '').slice(0, 300),
        line: f.lineNo ?? null,
        ours: f.inApp === true,
      })),
  };
}

type Answer = { body: unknown; link: string | null };

export class MobileLogsService {
  private readonly cache = new Map<
    string,
    { at: number; answer: Promise<Answer> }
  >();
  constructor(
    private readonly env: MobileLogsEnv = process.env as MobileLogsEnv,
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private settings() {
    const { SENTRY_READ_TOKEN: token, SENTRY_ORG: org } = this.env;
    const project = this.env.SENTRY_MOBILE_PROJECT;
    if (!token || !org || !project) return;
    const url = new URL(this.env.SENTRY_API_URL || 'https://sentry.io');
    // The token is only ever sent to Sentry itself.
    if (
      url.protocol !== 'https:' ||
      !/(^|\.)sentry\.io$/.test(url.hostname) ||
      !/^[a-z0-9_-]{1,60}$/.test(org) ||
      !/^[a-z0-9_-]{1,60}$/.test(project)
    )
      return;
    return { token, project, base: `${url.origin}/api/0/organizations/${org}` };
  }

  private async get(url: string, token: string): Promise<Answer> {
    const cached = this.cache.get(url);
    if (cached && this.now() - cached.at < CACHE_MS) return cached.answer;
    const answer = this.fetch(url, token);
    this.cache.delete(url);
    this.cache.set(url, { at: this.now(), answer });
    if (this.cache.size > CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    // A failure is not remembered, so Refresh can try again.
    answer.catch(() => {
      if (this.cache.get(url)?.answer === answer) this.cache.delete(url);
    });
    return answer;
  }

  private async fetch(url: string, token: string): Promise<Answer> {
    let response: Response;
    try {
      response = await this.request(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok)
        return {
          body: await response.json(),
          link: response.headers.get('link'),
        };
    } catch {
      // The cause can name the address called; it is not passed on.
      throw new ServiceUnavailableException();
    }
    if (response.status === 401 || response.status === 403) throw new Refused();
    if (response.status === 404) throw new NotFoundException();
    throw new ServiceUnavailableException();
  }

  async list(input: unknown): Promise<MobileLogPage> {
    const query = mobileLogQuerySchema.safeParse(input);
    if (!query.success)
      throw new BadRequestException('Check the filters and try again.');
    const q = query.data;
    const none = { checkedAt: null, items: [], nextCursor: null };
    const s = this.settings();
    if (!s) return { state: 'not-set-up', ...none };
    const params = new URLSearchParams({
      query: `is:${q.status} project:${s.project}`,
      statsPeriod: q.period,
      sort: 'date',
      limit: String(PAGE_SIZE),
      ...(q.cursor ? { cursor: q.cursor } : {}),
    });
    const url = `${s.base}/issues/?${params}`;
    let answer: Answer;
    try {
      answer = await this.get(url, s.token);
    } catch (error) {
      if (error instanceof Refused) return { state: 'refused', ...none };
      throw error;
    }
    if (!Array.isArray(answer.body)) throw new ServiceUnavailableException();
    const next =
      /rel="next"; results="true"; cursor="(\d{1,20}:\d{1,10}:[01])"/.exec(
        answer.link ?? '',
      )?.[1];
    return mobileLogPageSchema.parse({
      state: 'ok',
      checkedAt: new Date(this.cache.get(url)?.at ?? this.now()).toISOString(),
      items: answer.body
        .flatMap((row) => {
          const issue = issueSchema.safeParse(row).data;
          return issue?.project.slug === s.project ? [toEntry(issue)] : [];
        })
        .slice(0, PAGE_SIZE),
      nextCursor: next ?? null,
    });
  }

  async detail(id: string): Promise<MobileLogDetail> {
    const s = this.settings();
    if (!s || !mobileLogIdSchema.safeParse(id).success)
      throw new NotFoundException();
    try {
      const url = `${s.base}/issues/${id}/`;
      const issue = issueSchema.safeParse(
        (await this.get(url, s.token)).body,
      ).data;
      if (!issue) throw new ServiceUnavailableException();
      // The token can read every project; this page shows the app's only.
      if (issue.project.slug !== s.project) throw new NotFoundException();
      // Reports expire before the error itself does.
      const event = await this.get(`${url}events/latest/`, s.token).catch(
        (error: unknown) => {
          if (error instanceof NotFoundException) return undefined;
          throw error;
        },
      );
      const link = mobileLogDetailSchema.shape.link.safeParse(issue.permalink);
      return mobileLogDetailSchema.parse({
        ...toEntry(issue),
        latest: event ? readEvent(event.body) : null,
        link: link.data ?? null,
      });
    } catch (error) {
      if (error instanceof Refused) throw new ServiceUnavailableException();
      throw error;
    }
  }
}
