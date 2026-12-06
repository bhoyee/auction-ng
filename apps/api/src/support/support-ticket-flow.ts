import { randomUUID } from 'node:crypto';
import {
  DEFAULT_SLA_TARGETS,
  DEFAULT_SUPPORT_HOURS,
  addSupportMinutes,
  firstReplyDue,
  pickSupportAgent,
  staffPermissionsFor,
  supportAgentLoadStates,
  supportJoinedLine,
  type SupportChannel,
  type SupportHours,
  type SupportSlaTargets,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import { encryptPii, hashPii } from '../security/pii';

// What happens to a ticket when the buyer or a person acts. Called inside the
// same transaction as the message or action, after the row is locked.

type Tx = Prisma.TransactionClient;
export type TicketRules = SupportHours &
  SupportSlaTargets & {
    defaultChatLimit: number;
    autoCloseHours: number;
    awayAfterMinutes: number;
  };

export async function ticketRules(tx: Tx): Promise<TicketRules> {
  const row = await tx.supportSettings.findUnique({ where: { id: 1 } });
  if (!row)
    return {
      ...DEFAULT_SUPPORT_HOURS,
      ...DEFAULT_SLA_TARGETS,
      defaultChatLimit: 4,
      autoCloseHours: 72,
      awayAfterMinutes: 10,
    };
  return {
    opensMinute: row.opensMinute,
    closesMinute: row.closesMinute,
    openDays: row.openDays,
    chatFirstReplyMinutes: row.chatFirstReplyMinutes,
    ticketFirstReplyMinutes: row.ticketFirstReplyMinutes,
    nextReplyMinutes: row.nextReplyMinutes,
    defaultChatLimit: row.defaultChatLimit,
    autoCloseHours: row.autoCloseHours,
    awayAfterMinutes: row.awayAfterMinutes,
  };
}

const topicCategory: Record<string, string> = {
  payments: 'topup',
  wallet: 'topup',
  withdrawals: 'withdrawal',
  pickup: 'pickup',
  condition: 'condition',
  bidding: 'bidding',
  account: 'account',
};
export function categoryForTopic(topic: string) {
  return topicCategory[topic] ?? 'other';
}
export async function defaultTeamId(tx: Tx) {
  return (
    await tx.supportTeam.findUnique({
      where: { key: 'support' },
      select: { id: true },
    })
  )?.id;
}

export async function ticketEvent(
  tx: Tx,
  conversationId: string,
  type: string,
  actorId: string | null,
  data: Record<string, string | number | boolean | null> = {},
  requestKey?: string,
) {
  await tx.supportTicketEvent.create({
    data: { conversationId, type, actorId, data, requestKey },
  });
}

async function systemMessage(tx: Tx, conversationId: string, body: string) {
  const last = await tx.supportMessage.aggregate({
    where: { conversationId },
    _max: { sequence: true },
  });
  await tx.supportMessage.create({
    data: {
      conversationId,
      sequence: (last._max.sequence ?? -1) + 1,
      kind: 'system',
      bodyCiphertext: encryptPii(body, 'support-text'),
      requestKey: randomUUID(),
      requestHash: hashPii(body, 'support-request'),
    },
  });
}

/** The ticket now waits for a person: start the right reply clock. */
export async function onHandoff(tx: Tx, id: string, now = new Date()) {
  const row = await tx.supportConversation.findUniqueOrThrow({
    where: { id },
    select: {
      channel: true,
      state: true,
      firstRepliedAt: true,
      slaFirstDueAt: true,
      slaNextDueAt: true,
      teamId: true,
      handedOverAt: true,
    },
  });
  const rules = await ticketRules(tx);
  const first = !row.firstRepliedAt;
  await tx.supportConversation.update({
    where: { id },
    data: {
      lastMessageAt: now,
      ...(row.handedOverAt ? {} : { handedOverAt: now }),
      ...(row.teamId ? {} : { teamId: await defaultTeamId(tx) }),
      ...(first
        ? row.slaFirstDueAt
          ? {}
          : {
              slaFirstDueAt: firstReplyDue(
                row.channel as SupportChannel,
                now,
                rules,
                rules,
              ),
              slaBreachedAt: null,
            }
        : row.slaNextDueAt
          ? {}
          : {
              slaNextDueAt: addSupportMinutes(
                now,
                rules.nextReplyMinutes,
                rules,
              ),
              slaBreachedAt: null,
            }),
    },
  });
  await ticketEvent(tx, id, 'state', null, { to: 'waiting' });
}

/** A buyer wrote: wake the ticket and start the next-reply clock. */
export async function onBuyerMessage(tx: Tx, id: string, now = new Date()) {
  const row = await tx.supportConversation.findUniqueOrThrow({
    where: { id },
    select: { state: true, slaNextDueAt: true, firstRepliedAt: true },
  });
  const rules = await ticketRules(tx);
  const wake = row.state === 'waiting_buyer' || row.state === 'snoozed';
  const clock =
    row.firstRepliedAt &&
    ['open', 'waiting_buyer', 'snoozed'].includes(row.state) &&
    !row.slaNextDueAt;
  await tx.supportConversation.update({
    where: { id },
    data: {
      lastMessageAt: now,
      ...(wake ? { state: 'open', snoozedUntil: null } : {}),
      ...(clock
        ? {
            slaNextDueAt: addSupportMinutes(now, rules.nextReplyMinutes, rules),
            slaBreachedAt: null,
          }
        : {}),
    },
  });
  if (wake) await ticketEvent(tx, id, 'state', null, { to: 'open' });
}

/** A person replied in public: the reply clocks stop. */
export async function onStaffReply(
  tx: Tx,
  id: string,
  actorId: string,
  now = new Date(),
) {
  const row = await tx.supportConversation.findUniqueOrThrow({
    where: { id },
    select: { firstRepliedAt: true },
  });
  await tx.supportConversation.update({
    where: { id },
    data: {
      lastMessageAt: now,
      slaFirstDueAt: null,
      slaNextDueAt: null,
      slaBreachedAt: null,
      ...(row.firstRepliedAt ? {} : { firstRepliedAt: now }),
    },
  });
  if (!row.firstRepliedAt) await ticketEvent(tx, id, 'first_reply', actorId);
}

/** Chats each agent is handling now. */
export async function agentLoads(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await tx.supportConversation.groupBy({
    by: ['assigneeId'],
    where: {
      assigneeId: { in: ids },
      state: { in: [...supportAgentLoadStates] },
    },
    _count: true,
  });
  return new Map(rows.map((r) => [r.assigneeId ?? '', r._count]));
}

/**
 * Give waiting tickets, oldest first, to online agents with room. One router
 * at a time (advisory lock); each ticket row is locked and rechecked.
 */
export async function routeWaiting(tx: Tx, now = new Date(), max = 20) {
  const locked = await tx.$queryRaw<
    { ok: boolean }[]
  >`SELECT pg_try_advisory_xact_lock(7150, 1) AS ok`;
  if (!locked[0]?.ok) return [];
  const agents = await tx.supportAgent.findMany({
    where: { presence: 'online', user: { status: 'active', archivedAt: null } },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          role: true,
          staffMembership: {
            select: {
              role: { select: { permissions: true, archivedAt: true } },
            },
          },
        },
      },
    },
  });
  const eligible = agents.filter((a) => {
    const role = a.user.staffMembership?.role;
    return staffPermissionsFor(
      a.user.role,
      role ? (role.archivedAt ? [] : role.permissions) : undefined,
    ).includes('support.manage');
  });
  if (!eligible.length) return [];
  const loads = await agentLoads(
    tx,
    eligible.map((a) => a.userId),
  );
  const pool = eligible.map((a) => ({
    userId: a.userId,
    name: a.user.name,
    presence: 'online' as const,
    chatLimit: a.chatLimit,
    load: loads.get(a.userId) ?? 0,
    lastAssignedAt: a.lastAssignedAt,
  }));
  const waiting = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM support_conversations WHERE state='waiting' AND assignee_id IS NULL ORDER BY waiting_since, id LIMIT ${max} FOR UPDATE SKIP LOCKED`;
  const assigned: string[] = [];
  for (const { id } of waiting) {
    const agent = pickSupportAgent(pool);
    if (!agent) break;
    const name =
      pool.find((p) => p.userId === agent.userId)?.name ?? 'An agent';
    const row = await tx.supportConversation.findUniqueOrThrow({
      where: { id },
      select: { waitingSince: true },
    });
    await tx.supportConversation.update({
      where: { id },
      data: {
        state: 'open',
        assigneeId: agent.userId,
        version: { increment: 1 },
        updatedAt: now,
      },
    });
    const waited = row.waitingSince
      ? Math.max(
          0,
          Math.round((now.getTime() - row.waitingSince.getTime()) / 60_000),
        )
      : 0;
    await systemMessage(tx, id, supportJoinedLine(name, now, row.waitingSince));
    await ticketEvent(tx, id, 'assigned', null, {
      to: agent.userId,
      auto: true,
      waitedMinutes: waited,
    });
    await tx.supportAgent.update({
      where: { userId: agent.userId },
      data: { lastAssignedAt: now },
    });
    agent.load += 1;
    agent.lastAssignedAt = now;
    assigned.push(id);
  }
  return assigned;
}
