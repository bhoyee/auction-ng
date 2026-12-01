import { z } from 'zod';
import { pageCursorSchema } from './page-schemas';

// Fraud and risk (owner decisions 2026-11-30). Rules check an action the
// moment it happens; the window is only how far back a check looks.
export const RISK_RULE_KEYS = [
  'account_takeover',
  'money_in_out',
  'linked_suspended',
  'linked_same_lot',
  'many_accounts_device',
  'bid_cancellations',
  'refunds_disputes',
] as const;
export type RiskRuleKey = (typeof RISK_RULE_KEYS)[number];
export const RISK_SEVERITIES = ['high', 'medium', 'low'] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];
export const RISK_ACTIONS = ['flag', 'hold_withdrawals', 'suspend'] as const;
export type RiskAction = (typeof RISK_ACTIONS)[number];

type ParamSpec = {
  label: string;
  unit: 'hours' | 'days' | 'percent' | 'count';
  min: number;
  max: number;
};
// What each rule means in plain words, and the numbers staff can change.
export const RISK_RULE_INFO: Record<
  RiskRuleKey,
  {
    label: string;
    description: string;
    params: Record<string, ParamSpec & { default: number }>;
  }
> = {
  account_takeover: {
    label: 'Account takeover pattern',
    description:
      'A withdrawal from a device new to the account, soon after the payout bank changed.',
    params: {
      newDeviceHours: {
        label: 'Device counts as new for',
        unit: 'hours',
        min: 1,
        max: 720,
        default: 24,
      },
      bankChangeHours: {
        label: 'Bank change counts as recent for',
        unit: 'hours',
        min: 1,
        max: 720,
        default: 24,
      },
    },
  },
  money_in_out: {
    label: 'Money in and out without buying',
    description:
      'A withdrawal of topped-up money that was not used to buy items. Bidding without winning is let through a set number of times, then held.',
    params: {
      windowDays: {
        label: 'Look back',
        unit: 'days',
        min: 1,
        max: 90,
        default: 30,
      },
      spendPercent: {
        label: 'Hold when items bought are below',
        unit: 'percent',
        min: 1,
        max: 100,
        default: 10,
      },
      bidOnlyAllowed: {
        label: 'Bid-only withdrawals let through',
        unit: 'count',
        min: 0,
        max: 20,
        default: 2,
      },
      bidOnlyWindowDays: {
        label: 'Count bid-only withdrawals over',
        unit: 'days',
        min: 1,
        max: 365,
        default: 90,
      },
    },
  },
  linked_suspended: {
    label: 'Linked to a suspended account',
    description:
      'A buyer signs in on a phone or browser used by a suspended buyer.',
    params: {},
  },
  linked_same_lot: {
    label: 'Linked accounts bidding on the same lot',
    description: 'Accounts that share a phone or browser bid on the same item.',
    params: {},
  },
  many_accounts_device: {
    label: 'Many accounts on one device',
    description: 'Several buyer accounts sign in on the same phone or browser.',
    params: {
      accounts: {
        label: 'Accounts on one device',
        unit: 'count',
        min: 2,
        max: 20,
        default: 3,
      },
      windowDays: {
        label: 'Look back',
        unit: 'days',
        min: 1,
        max: 365,
        default: 90,
      },
    },
  },
  bid_cancellations: {
    label: 'Repeated bid cancellations',
    description: 'More approved bid cancellations than usual.',
    params: {
      count: {
        label: 'Flag after more than',
        unit: 'count',
        min: 1,
        max: 50,
        default: 3,
      },
      windowDays: {
        label: 'Look back',
        unit: 'days',
        min: 1,
        max: 365,
        default: 30,
      },
    },
  },
  refunds_disputes: {
    label: 'Frequent refund requests or disputes',
    description: 'More refund requests or invoice disputes than usual.',
    params: {
      count: {
        label: 'Flag after more than',
        unit: 'count',
        min: 1,
        max: 50,
        default: 3,
      },
      windowDays: {
        label: 'Look back',
        unit: 'days',
        min: 1,
        max: 365,
        default: 30,
      },
    },
  },
};

// Which automatic actions make sense for each rule. Withdrawal rules hold
// the money; device rules can suspend; the rest only flag.
export const RISK_RULE_ACTIONS: Record<RiskRuleKey, readonly RiskAction[]> = {
  account_takeover: ['flag', 'hold_withdrawals'],
  money_in_out: ['flag', 'hold_withdrawals'],
  linked_suspended: ['flag', 'hold_withdrawals', 'suspend'],
  linked_same_lot: ['flag', 'hold_withdrawals', 'suspend'],
  many_accounts_device: ['flag', 'hold_withdrawals'],
  bid_cancellations: ['flag'],
  refunds_disputes: ['flag'],
};

export function riskRuleParams(
  key: RiskRuleKey,
  stored: unknown,
): Record<string, number> {
  const out: Record<string, number> = {};
  const value =
    stored && typeof stored === 'object'
      ? (stored as Record<string, unknown>)
      : {};
  for (const [name, spec] of Object.entries(RISK_RULE_INFO[key].params)) {
    const raw = value[name];
    out[name] =
      typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw >= spec.min &&
      raw <= spec.max
        ? raw
        : spec.default;
  }
  return out;
}

const ruleKey = z.enum(RISK_RULE_KEYS);
const params = z.record(z.string().max(40), z.number().int().min(0).max(1000));
export const riskRuleSchema = z
  .object({
    key: ruleKey,
    enabled: z.boolean(),
    severity: z.enum(RISK_SEVERITIES),
    action: z.enum(RISK_ACTIONS),
    params,
    revision: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().nullable(),
  })
  .strict();
export type RiskRule = z.infer<typeof riskRuleSchema>;
export const riskRulesSchema = z
  .object({ items: z.array(riskRuleSchema) })
  .strict();
export const riskRuleUpdateSchema = z
  .object({
    key: ruleKey,
    enabled: z.boolean(),
    severity: z.enum(RISK_SEVERITIES),
    action: z.enum(RISK_ACTIONS),
    params,
    expectedRevision: z.number().int().nonnegative().max(2147483645),
    reason: z.string().trim().min(5).max(240),
    idempotencyKey: z.uuid(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!RISK_RULE_ACTIONS[value.key].includes(value.action))
      ctx.addIssue({
        code: 'custom',
        path: ['action'],
        message: 'This rule cannot take that automatic action.',
      });
    const specs = RISK_RULE_INFO[value.key].params;
    for (const name of Object.keys(value.params))
      if (!(name in specs))
        ctx.addIssue({
          code: 'custom',
          path: ['params', name],
          message: 'Unknown setting.',
        });
    for (const [name, spec] of Object.entries(specs)) {
      const v = value.params[name];
      if (v === undefined || v < spec.min || v > spec.max)
        ctx.addIssue({
          code: 'custom',
          path: ['params', name],
          message: `Enter a whole number from ${spec.min} to ${spec.max}.`,
        });
    }
  });
export type RiskRuleUpdate = z.infer<typeof riskRuleUpdateSchema>;

const person = z
  .object({ id: z.uuid(), name: z.string(), email: z.string() })
  .strict();
export const RISK_FLAG_STATUSES = ['open', 'dismissed', 'actioned'] as const;
export const riskFlagSchema = z
  .object({
    id: z.uuid(),
    buyer: person.extend({ status: z.string(), updatedAt: z.iso.datetime() }),
    ruleKey: ruleKey,
    severity: z.enum(RISK_SEVERITIES),
    status: z.enum(RISK_FLAG_STATUSES),
    autoAction: z.enum(['none', 'held', 'suspended']),
    related: z.array(person),
    evidence: z.array(
      z.object({ label: z.string(), value: z.string() }).strict(),
    ),
    withdrawalId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    resolvedAt: z.iso.datetime().nullable(),
    resolvedBy: z.string().nullable(),
    note: z.string().nullable(),
  })
  .strict();
export type RiskFlag = z.infer<typeof riskFlagSchema>;
export const riskFlagPageSchema = z
  .object({ items: z.array(riskFlagSchema), nextCursor: z.string().nullable() })
  .strict();
export const riskFlagListInputSchema = z
  .object({
    status: z.enum(RISK_FLAG_STATUSES).default('open'),
    severity: z.enum(RISK_SEVERITIES).optional(),
    rule: ruleKey.optional(),
    userId: z.uuid().optional(),
    // Live search by buyer name, or a full email address (2026-12-01).
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: pageCursorSchema,
  })
  .strict();

export const riskAccountRowSchema = z
  .object({
    buyer: person.extend({ status: z.string(), updatedAt: z.iso.datetime() }),
    watchedAt: z.iso.datetime().nullable(),
    watchedBy: z.string().nullable(),
    watchNote: z.string().nullable(),
    withdrawalsHeldAt: z.iso.datetime().nullable(),
    withdrawalsHeldReason: z.string().nullable(),
    suspendedByRule: ruleKey.nullable(),
    activeStrikes: z.number().int().nonnegative(),
    openFlags: z.number().int().nonnegative(),
    lastFlagAt: z.iso.datetime().nullable(),
  })
  .strict();
export type RiskAccountRow = z.infer<typeof riskAccountRowSchema>;
export const riskAccountPageSchema = z
  .object({
    items: z.array(riskAccountRowSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const riskAccountListInputSchema = z
  .object({
    view: z.enum(['watched', 'suspended', 'held']),
    // Live search by buyer name, or a full email address (2026-12-01).
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: pageCursorSchema,
  })
  .strict();

export const riskStrikeSchema = z
  .object({
    id: z.uuid(),
    buyer: person,
    reason: z.string(),
    issuedBy: z.string().nullable(),
    createdAt: z.iso.datetime(),
    revokedAt: z.iso.datetime().nullable(),
  })
  .strict();
export const riskStrikePageSchema = z
  .object({
    items: z.array(riskStrikeSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const riskStrikeListInputSchema = z
  .object({
    // Live search by buyer name, or a full email address (2026-12-01).
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: pageCursorSchema,
  })
  .strict();

export const riskAccountSchema = riskAccountRowSchema
  .extend({
    linked: z.array(person.extend({ status: z.string() })),
    flags: z.array(riskFlagSchema),
    strikes: z.array(riskStrikeSchema),
  })
  .strict();
export type RiskAccount = z.infer<typeof riskAccountSchema>;

export const riskCountsSchema = z
  .object({
    openFlags: z.number().int().nonnegative(),
    openHigh: z.number().int().nonnegative(),
    watched: z.number().int().nonnegative(),
    suspended: z.number().int().nonnegative(),
    held: z.number().int().nonnegative(),
  })
  .strict();
export type RiskCounts = z.infer<typeof riskCountsSchema>;

const note = z.string().trim().min(5).max(500);
export const riskFlagResolveSchema = z
  .object({
    id: z.uuid(),
    decision: z.enum(['dismissed', 'actioned']),
    note,
    idempotencyKey: z.uuid(),
  })
  .strict();
export const riskStrikeRevokeSchema = z
  .object({ id: z.uuid(), note, idempotencyKey: z.uuid() })
  .strict();
export type RiskStrikeRevoke = z.infer<typeof riskStrikeRevokeSchema>;
export type RiskFlagResolve = z.infer<typeof riskFlagResolveSchema>;
export const riskActionResultSchema = z
  .object({ id: z.string(), message: z.string() })
  .strict();
export const riskAccountActionSchema = z
  .object({
    userId: z.uuid(),
    operation: z.enum(['watch', 'unwatch', 'hold_withdrawals', 'release_hold']),
    note,
    idempotencyKey: z.uuid(),
  })
  .strict();
export type RiskAccountAction = z.infer<typeof riskAccountActionSchema>;

export {
  ACCOUNT_REVIEW_MESSAGE,
  WITHDRAWAL_REVIEW_MESSAGE,
} from './withdrawal-review';
