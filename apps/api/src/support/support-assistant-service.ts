import { ConflictException, ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import {
  assistantGreeting,
  mergeAssistantCopy,
  runAssistant,
  supportAssistantDefaults,
  supportAssistantFlowKeys,
  supportAssistantFlowLabels,
  supportAssistantLabelKeys,
  supportAssistantPageSchema,
  supportAssistantUpdateSchema,
  supportClosedNote,
  SUPPORT_ASSISTANT_LABEL_MAX,
  type AssistantContext,
  type AssistantInput,
  type AssistantLookups,
  type AssistantOutcome,
  type AssistantState,
  type SupportAssistantFlowKey,
  ledgerNumber,
} from '@auction-ng/shared';

import type { Prisma, PrismaClient } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import { encryptPii } from '../security/pii';
import type { HelpArticleService } from './help-article-service';
import { input } from './support-composer-service';
import { ticketRules } from './support-ticket-flow';

// The guided assistant on the server (support part 3a, 2026-12-06): its
// settings, and the look-ups it may make. Each look-up reads only the
// conversation buyer's own records, and nothing calls Paystack.

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;
const lagosSlot = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at);
const kobo = (value: bigint) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};
const stateSchema = z
  .object({
    flow: z.enum(supportAssistantFlowKeys).optional(),
    step: z.string().max(24).optional(),
    replies: z.number().int().min(0).max(1000).optional(),
    invoiceId: z.uuid().optional(),
    reason: z.string().max(24).optional(),
  })
  .catch({});
const copySchema = z.record(z.string(), z.unknown()).catch({});

export class SupportAssistantService {
  constructor(
    private readonly db: PrismaClient,
    private readonly articles: HelpArticleService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Words, switches and the support-hours note, read inside a transaction. */
  async context(tx: Tx, firstName: string): Promise<AssistantContext> {
    const [rows, rules] = await Promise.all([
      tx.supportAssistantFlow.findMany(),
      ticketRules(tx),
    ]);
    const enabled = Object.fromEntries(
      supportAssistantFlowKeys.map((k) => [
        k,
        rows.find((r) => r.key === k)?.enabled ?? true,
      ]),
    ) as Record<SupportAssistantFlowKey, boolean>;
    return {
      copy: mergeAssistantCopy(
        Object.fromEntries(rows.map((r) => [r.key, copySchema.parse(r.copy)])),
      ),
      enabled,
      firstName,
      closedNote: supportClosedNote(this.now(), rules),
    };
  }
  /** The buyer's own records, for the assistant. */
  lookups(tx: Tx, buyerId: string): AssistantLookups {
    const since = new Date(this.now().getTime() - 3 * DAY);
    return {
      transfers: async () => {
        const [payments, missed] = await Promise.all([
          tx.payment.findMany({
            where: {
              userId: buyerId,
              fundingMethod: { in: ['bank_transfer', 'checkout_transfer'] },
              createdAt: { gte: since },
              status: { in: ['pending', 'credited'] },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
            select: {
              id: true,
              amountKobo: true,
              status: true,
              createdAt: true,
              verifiedAt: true,
            },
          }),
          // Money Paystack received for this buyer that we haven't recorded.
          tx.reconciliationException.findMany({
            where: {
              userId: buyerId,
              kind: 'missing_ours',
              direction: 'in',
              status: 'open',
              createdAt: { gte: since },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
            select: { id: true, paystackKobo: true, createdAt: true },
          }),
        ]);
        const journals = await tx.ledgerJournal.findMany({
          where: { subjectId: { in: payments.map((p) => p.id) } },
          select: { subjectId: true, seq: true },
        });
        return [
          ...payments.map((p) => {
            const journal = journals.find((j) => j.subjectId === p.id);
            return {
              ref: 'p-' + p.id,
              amountKobo: kobo(p.amountKobo),
              at: p.verifiedAt ?? p.createdAt,
              credited: p.status === 'credited',
              entry: journal ? ledgerNumber(journal.seq) : null,
            };
          }),
          ...missed
            .filter((m) => m.paystackKobo !== null)
            .map((m) => ({
              ref: 'r-' + m.id,
              amountKobo: kobo(m.paystackKobo ?? 0n),
              at: m.createdAt,
              credited: false,
              entry: null,
            })),
        ];
      },
      pickups: async () => {
        const rows = await tx.fulfilment.findMany({
          where: {
            userId: buyerId,
            type: 'pickup',
            collectedAt: null,
            status: { notIn: ['collected', 'cancelled'] },
          },
          orderBy: [{ slotAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
          take: 5,
          select: {
            invoiceId: true,
            slotAt: true,
            location: { select: { name: true } },
          },
        });
        return rows.map((r) => ({
          invoiceId: r.invoiceId,
          hub: r.location.name,
          slot: r.slotAt ? lagosSlot(r.slotAt) : null,
        }));
      },
      invoices: async () =>
        (
          await tx.invoice.findMany({
            where: { userId: buyerId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
            select: { id: true, number: true, totalKobo: true },
          })
        ).map((i) => ({
          id: i.id,
          number: i.number,
          totalKobo: kobo(i.totalKobo),
        })),
      articles: async (query, topic) =>
        (await this.articles.search(query, topic, 3, tx)).map((a) => ({
          slug: a.slug,
          title: a.title,
        })),
    };
  }
  /**
   * Fill the help articles before a chat transaction opens, so the first
   * chat ever doesn't seed them while holding the buyer's lock.
   */
  warm() {
    return this.articles.ensureSeeded();
  }
  async greeting(tx: Tx, firstName: string) {
    const ctx = await this.context(tx, firstName);
    return { message: assistantGreeting(ctx), closedNote: ctx.closedNote };
  }
  async respond(
    tx: Tx,
    conversation: { buyerId: string; assistantState: unknown },
    firstName: string,
    value: AssistantInput,
  ): Promise<AssistantOutcome> {
    const state: AssistantState = stateSchema.parse(
      conversation.assistantState,
    );
    return runAssistant(
      state,
      value,
      await this.context(tx, firstName),
      this.lookups(tx, conversation.buyerId),
    );
  }

  // ── Cards for the assistant's look-ups ───────────────────────────────────
  /** Transfer and pickup cards, only for the conversation's buyer. */
  async cards(buyerId: string, refs: { type: string; ref: string }[]) {
    const transferRefs = refs.filter((r) => r.type === 'transfer');
    const paymentIds = transferRefs
      .filter((r) => r.ref.startsWith('p-'))
      .map((r) => r.ref.slice(2));
    const reconIds = transferRefs
      .filter((r) => r.ref.startsWith('r-'))
      .map((r) => r.ref.slice(2));
    const pickupIds = refs.filter((r) => r.type === 'pickup').map((r) => r.ref);
    const [payments, missed, pickups, journals] = await Promise.all([
      paymentIds.length
        ? this.db.payment.findMany({
            where: { id: { in: paymentIds }, userId: buyerId },
            select: {
              id: true,
              amountKobo: true,
              status: true,
              createdAt: true,
              verifiedAt: true,
            },
          })
        : [],
      reconIds.length
        ? this.db.reconciliationException.findMany({
            where: { id: { in: reconIds }, userId: buyerId },
            select: {
              id: true,
              paystackKobo: true,
              createdAt: true,
              status: true,
            },
          })
        : [],
      pickupIds.length
        ? this.db.fulfilment.findMany({
            where: { invoiceId: { in: pickupIds }, userId: buyerId },
            select: {
              invoiceId: true,
              slotAt: true,
              invoice: { select: { number: true } },
              location: { select: { name: true, address: true } },
            },
          })
        : [],
      paymentIds.length
        ? this.db.ledgerJournal.findMany({
            where: { subjectId: { in: paymentIds } },
            select: { subjectId: true, seq: true },
          })
        : [],
    ]);
    return { payments, missed, pickups, journals };
  }

  // ── Settings (staff) ─────────────────────────────────────────────────────
  private async access(tx: Tx, who: AuthIdentity) {
    const access = await requireStaffPermission(
      tx,
      who.user.id,
      'support.manage',
    );
    return { lead: access.permissions.includes('support.lead') };
  }
  async settings(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      const since = new Date(this.now().getTime() - 30 * DAY);
      const [rows, stats] = await Promise.all([
        tx.supportAssistantFlow.findMany({
          include: { updatedBy: { select: { name: true } } },
        }),
        tx.$queryRaw<
          { flow: string; outcome: string; n: number }[]
        >`SELECT data->>'flow' AS flow, data->>'outcome' AS outcome, count(*)::int AS n
          FROM support_ticket_events
          WHERE type = 'assistant' AND created_at >= ${since}
          GROUP BY 1, 2`,
      ]);
      const count = (flow: string, outcome: string) =>
        stats.find((s) => s.flow === flow && s.outcome === outcome)?.n ?? 0;
      return supportAssistantPageSchema.parse({
        canEdit: lead,
        items: supportAssistantFlowKeys.map((key) => {
          const row = rows.find((r) => r.key === key);
          const copy = mergeAssistantCopy(
            row ? { [key]: copySchema.parse(row.copy) } : {},
          )[key];
          return {
            key,
            label: supportAssistantFlowLabels[key],
            enabled: row?.enabled ?? true,
            copy,
            defaults: supportAssistantDefaults[key],
            version: row?.version ?? 0,
            updatedAt: (row?.updatedAt ?? new Date(0)).toISOString(),
            updatedByName: row?.updatedBy?.name ?? null,
            stats: {
              started: count(key, 'started'),
              solved: count(key, 'solved'),
              handedOver: count(key, 'handoff'),
            },
          };
        }),
      });
    });
  }
  async update(who: AuthIdentity, key: string, body: unknown) {
    const flow = input(z.enum(supportAssistantFlowKeys), key);
    const value = input(supportAssistantUpdateSchema, body);
    const known: readonly string[] = Object.keys(
      supportAssistantDefaults[flow],
    );
    const labels = supportAssistantLabelKeys[flow] ?? [];
    for (const [field, text] of Object.entries(value.copy ?? {})) {
      if (!known.includes(field))
        throw new ConflictException('Refresh the page and try again.');
      if (labels.includes(field) && text.length > SUPPORT_ASSISTANT_LABEL_MAX)
        throw new ConflictException(
          `Keep button labels to ${SUPPORT_ASSISTANT_LABEL_MAX} characters.`,
        );
    }
    await this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      if (!lead)
        throw new ForbiddenException(
          'Only a support team lead can change the assistant.',
        );
      await tx.$queryRaw`SELECT key FROM support_assistant_flows WHERE key=${flow} FOR UPDATE`;
      const row = await tx.supportAssistantFlow.findUnique({
        where: { key: flow },
      });
      if (!row || row.version !== value.expectedVersion)
        throw new ConflictException(
          'The assistant changed since you opened it. Refresh and try again.',
        );
      const before = { enabled: row.enabled, copy: copySchema.parse(row.copy) };
      // Empty texts go back to the default, so only real changes are kept.
      const copy = { ...before.copy };
      for (const [field, text] of Object.entries(value.copy ?? {}))
        if (text) copy[field] = text;
        else delete copy[field];
      const after = { enabled: value.enabled ?? row.enabled, copy };
      await tx.supportAssistantFlow.update({
        where: { key: flow },
        data: {
          enabled: after.enabled,
          copy: copy as Prisma.InputJsonValue,
          version: { increment: 1 },
          updatedById: who.user.id,
          updatedAt: this.now(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'support.assistant_updated',
          entityType: 'support_assistant_flow',
          entityId: flow,
          beforeCiphertext: encryptPii(
            JSON.stringify({ flow, ...before }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ flow, ...after }),
            'audit',
          ),
        },
      });
    });
    return this.settings(who);
  }
}
