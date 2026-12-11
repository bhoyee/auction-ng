import {
  ratioPercent,
  supportCategoryLabels,
  type SupportCategory,
} from '@auction-ng/shared';
import {
  bucketChart,
  kpi,
  lagosEnd,
  lagosStart,
  n,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Support report, read live from support_conversations (small next to bids).
// First reply is measured exactly as the Tickets page measures it: from the
// hand-over to staff to the first staff reply, live chats only. Email is not
// a separate channel yet, so email conversations count as tickets.

const topicLabels: Record<string, string> = {
  bidding: 'Bidding',
  payments: 'Payments',
  wallet: 'Wallet',
  withdrawals: 'Withdrawals',
  pickup: 'Pickup',
  condition: 'Item condition',
  account: 'Account',
  other: 'Other',
};
const minutes = (seconds: number | null) =>
  seconds === null ? null : Math.round((Math.max(0, seconds) / 60) * 10) / 10;
const rating = (v: number | null) =>
  v === null ? null : Math.round(v * 10) / 10;

export async function supportReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range } = c;
  const figures = async (r: { from: string; to: string }) => {
    const start = lagosStart(r.from);
    const end = lagosEnd(r.to);
    const [k] = await tx.$queryRaw<
      {
        tickets: number;
        chat: number | null;
        handed: number;
        breached: number;
        rating: number | null;
        ratings: number;
      }[]
    >`
      SELECT
        count(*) FILTER (WHERE created_at >= ${start} AND created_at < ${end})::int AS tickets,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - handed_over_at))
          FILTER (WHERE channel = 'live_chat' AND first_replied_at >= ${start} AND first_replied_at < ${end}))::float AS chat,
        count(*) FILTER (WHERE handed_over_at >= ${start} AND handed_over_at < ${end})::int AS handed,
        count(*) FILTER (WHERE handed_over_at >= ${start} AND handed_over_at < ${end}
          AND sla_breached_at IS NOT NULL)::int AS breached,
        avg(rating) FILTER (WHERE rated_at >= ${start} AND rated_at < ${end})::float AS rating,
        count(*) FILTER (WHERE rated_at >= ${start} AND rated_at < ${end})::int AS ratings
      FROM support_conversations
      WHERE created_at < ${end}`;
    return {
      tickets: k?.tickets ?? 0,
      firstReply: minutes(k?.chat ?? null),
      pastSla: ratioPercent(k?.breached ?? 0, k?.handed ?? 0),
      rating: rating(k?.rating ?? null),
      ratings: k?.ratings ?? 0,
    };
  };
  const now = await figures(range);
  const before = range.previous ? await figures(range.previous) : null;

  const start = lagosStart(range.from);
  const end = lagosEnd(range.to);
  const days = await tx.$queryRaw<
    { day: string; chat: bigint; ticket: bigint }[]
  >`
    SELECT to_char((created_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS day,
      count(*) FILTER (WHERE channel = 'live_chat')::bigint AS chat,
      count(*) FILTER (WHERE channel <> 'live_chat')::bigint AS ticket
    FROM support_conversations
    WHERE created_at >= ${lagosStart(c.earliest)} AND created_at < ${end}
    GROUP BY 1`;

  const byCategory = await tx.$queryRaw<
    {
      key: string | null;
      tickets: bigint;
      solved: bigint;
      reply: number | null;
      handed: bigint;
      breached: bigint;
      rating: number | null;
    }[]
  >`
    SELECT category_key AS key, count(*)::bigint AS tickets,
      count(*) FILTER (WHERE state IN ('solved', 'closed'))::bigint AS solved,
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - handed_over_at))
        FILTER (WHERE first_replied_at IS NOT NULL AND handed_over_at IS NOT NULL))::float AS reply,
      count(*) FILTER (WHERE handed_over_at IS NOT NULL)::bigint AS handed,
      count(*) FILTER (WHERE handed_over_at IS NOT NULL AND sla_breached_at IS NOT NULL)::bigint AS breached,
      avg(rating)::float AS rating
    FROM support_conversations
    WHERE created_at >= ${start} AND created_at < ${end}
    GROUP BY category_key`;

  const byAgent = await tx.$queryRaw<
    {
      id: string;
      name: string;
      tickets: bigint;
      solved: bigint;
      reply: number | null;
      breached: bigint;
      rating: number | null;
      ratings: bigint;
    }[]
  >`
    SELECT u.id::text AS id, u.name, count(*)::bigint AS tickets,
      count(*) FILTER (WHERE s.state IN ('solved', 'closed'))::bigint AS solved,
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.first_replied_at - s.handed_over_at))
        FILTER (WHERE s.first_replied_at IS NOT NULL))::float AS reply,
      count(*) FILTER (WHERE s.sla_breached_at IS NOT NULL)::bigint AS breached,
      avg(s.rating)::float AS rating, count(s.rating)::bigint AS ratings
    FROM support_conversations s JOIN users u ON u.id = s.assignee_id
    WHERE s.handed_over_at >= ${start} AND s.handed_over_at < ${end}
    GROUP BY u.id, u.name
    ORDER BY tickets DESC, u.name LIMIT 30`;

  const byTopic = await tx.$queryRaw<
    { topic: string; tickets: bigint; bot: bigint; handed: bigint }[]
  >`
    SELECT topic, count(*)::bigint AS tickets,
      count(*) FILTER (WHERE state IN ('solved', 'closed') AND handed_over_at IS NULL)::bigint AS bot,
      count(*) FILTER (WHERE handed_over_at IS NOT NULL)::bigint AS handed
    FROM support_conversations
    WHERE created_at >= ${start} AND created_at < ${end}
    GROUP BY topic`;
  const topicTotals = byTopic.reduce(
    (a, t) => ({
      tickets: a.tickets + n(t.tickets),
      bot: a.bot + n(t.bot),
      handed: a.handed + n(t.handed),
    }),
    { tickets: 0, bot: 0, handed: 0 },
  );

  return {
    rule: 'a ticket counts on the day it started (WAT)',
    kpis: [
      kpi('tickets', now.tickets, before?.tickets ?? null),
      kpi('firstReplyChat', now.firstReply, before?.firstReply ?? null),
      kpi('pastSla', now.pastSla, before?.pastSla ?? null),
      kpi(
        'satisfaction',
        now.rating,
        before?.rating ?? null,
        `${now.ratings.toLocaleString('en-NG')} ratings`,
      ),
    ],
    chart: bucketChart(
      range,
      days.map((d) => ({
        day: d.day,
        values: { chat: n(d.chat), ticket: n(d.ticket) },
      })),
      {
        title: `Tickets by ${range.group}`,
        subtitle: 'Conversations started, by channel',
        kind: 'stacked',
        format: 'count',
        series: [
          { key: 'chat', label: 'Live chat' },
          { key: 'ticket', label: 'Ticket' },
        ],
      },
    ),
    tables: [
      table({
        id: 'categories',
        title: 'By category',
        subtitle: 'Tickets started in the period',
        columns: [
          { key: 'name', label: 'Category', format: 'text' },
          { key: 'tickets', label: 'Tickets', format: 'count' },
          { key: 'solved', label: 'Solved', format: 'percent' },
          { key: 'reply', label: 'First reply (min)', format: 'minutes' },
          { key: 'pastSla', label: 'Past SLA', format: 'percent' },
          { key: 'rating', label: 'Rating', format: 'count' },
        ],
        rows: byCategory
          .map((r) => ({
            id: r.key ?? 'none',
            cells: {
              name:
                r.key === null
                  ? 'Not categorised'
                  : (supportCategoryLabels[r.key as SupportCategory] ?? r.key),
              tickets: n(r.tickets),
              solved: ratioPercent(n(r.solved), n(r.tickets)),
              reply: minutes(r.reply),
              pastSla: ratioPercent(n(r.breached), n(r.handed)),
              rating: rating(r.rating),
            },
          }))
          .sort((a, b) => b.cells.tickets - a.cells.tickets),
      }),
      table({
        id: 'agents',
        title: 'By agent',
        subtitle:
          'Tickets handed to staff in the period, by who they are assigned to',
        columns: [
          { key: 'name', label: 'Agent', format: 'text' },
          { key: 'tickets', label: 'Tickets', format: 'count' },
          { key: 'solved', label: 'Solved', format: 'count' },
          { key: 'reply', label: 'First reply (min)', format: 'minutes' },
          { key: 'pastSla', label: 'Past SLA', format: 'percent' },
          { key: 'rating', label: 'Rating', format: 'count' },
        ],
        rows: byAgent.map((a) => ({
          id: a.id,
          cells: {
            name: a.name,
            tickets: n(a.tickets),
            solved: n(a.solved),
            reply: minutes(a.reply),
            pastSla: ratioPercent(n(a.breached), n(a.tickets)),
            rating: n(a.ratings) ? rating(a.rating) : null,
          },
        })),
      }),
      table({
        id: 'assistant',
        title: 'Assistant flows',
        subtitle:
          'What buyers asked about, and how often the assistant solved it alone',
        columns: [
          { key: 'name', label: 'Topic', format: 'text' },
          { key: 'tickets', label: 'Conversations', format: 'count' },
          { key: 'bot', label: 'Solved by assistant', format: 'count' },
          { key: 'handed', label: 'Handed to staff', format: 'count' },
          {
            key: 'share',
            label: 'Solved alone',
            format: 'percent',
            share: true,
          },
        ],
        rows: byTopic
          .map((t) => ({
            id: t.topic,
            cells: {
              name: topicLabels[t.topic] ?? t.topic,
              tickets: n(t.tickets),
              bot: n(t.bot),
              handed: n(t.handed),
              share: ratioPercent(n(t.bot), n(t.tickets)),
            },
          }))
          .sort((a, b) => b.cells.tickets - a.cells.tickets),
        totals: byTopic.length
          ? {
              name: 'All topics',
              ...topicTotals,
              share: ratioPercent(topicTotals.bot, topicTotals.tickets),
            }
          : null,
      }),
    ],
    heatmap: null,
  };
}
