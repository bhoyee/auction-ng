import { StyleSheet, View } from 'react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import {
  COLLECTION_POLICY,
  DEFAULT_FEE_RULES,
  FIXED_PRICE_TAX_BPS,
  databaseValues,
  formatNaira,
  type FeeRules,
} from '@auction-ng/shared';
import { Body } from './controls';
import { ConditionBadge } from './condition-badge';
import { n } from './native-styles';
import { colors } from './styles';
import { productInformationRows } from '../../lib/product-information';
import { useConditionGuide } from '../../lib/conditions';

/**
 * The item page's information sections in the website's order and layout
 * (2026-11-29): Product information after the description, then (after the
 * bid history) Condition, Pickup and delivery and Deal policies, each its own
 * card instead of one merged block.
 */

const percent = (bps: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'percent',
    maximumFractionDigits: 2,
  }).format(bps / 10000);

type Condition = (typeof databaseValues.lotConditions)[number];

export function ProductInformation({
  lot,
}: {
  lot: {
    condition: Condition;
    lotNumber: string;
    category: { name: string };
    brand?: string | null;
    details: { name: string; value: string }[];
    retailPriceKobo: number;
    location: { name: string };
  };
}) {
  const rows = productInformationRows(lot);
  return (
    <View style={n.surface}>
      <Body tone="section" accessibilityRole="header">
        Product information
      </Body>
      <View style={s.grid}>
        {rows.map((row) => (
          <View key={row.name} style={s.cell}>
            <Body tone="fine">{row.name}</Body>
            {row.kind === 'condition' ? (
              <View style={s.badge}>
                <ConditionBadge condition={lot.condition} />
              </View>
            ) : (
              <Body style={[s.value, row.tabular && s.tabular]}>
                {row.value}
              </Body>
            )}
          </View>
        ))}
      </View>
    </View>
  );
}

export function ConditionSection({
  condition,
  demo,
}: {
  condition: Condition;
  demo: boolean;
}) {
  const own = useConditionGuide().find((g) => g.key === condition);
  return (
    <View style={n.surface}>
      <Body tone="section" accessibilityRole="header">
        Condition
      </Body>
      <View style={s.badge}>
        <ConditionBadge condition={condition} />
      </View>
      {own && (
        <Body style={s.copy}>
          <Body style={s.strong}>This item is {own.label.toLowerCase()}:</Body>{' '}
          {own.meaning}
        </Body>
      )}
      <Body style={s.copy}>
        Read the description and examine every photo for what is included, any
        wear and missing parts.{' '}
        {demo
          ? 'This is a demo condition grade, not an inspection of real inventory.'
          : 'Contact the warehouse if you need more information before bidding.'}
      </Body>
    </View>
  );
}

export function PickupDelivery() {
  return (
    <View style={n.surface}>
      <Body tone="section" accessibilityRole="header">
        Pickup and delivery
      </Body>
      <Body style={s.copy}>
        Collect after payment with your private pickup pass. Confirm the
        warehouse hours before travelling. Partner delivery comes later.
      </Body>
    </View>
  );
}

export function DealPolicies({
  startPriceKobo,
  rules = DEFAULT_FEE_RULES,
  feesUnavailable = false,
  fixedPriceAvailable,
  pickupStorage,
}: {
  startPriceKobo: number;
  rules?: FeeRules;
  feesUnavailable?: boolean;
  fixedPriceAvailable: boolean;
  pickupStorage?: { dailyKobo: number; capKobo: number } | null;
}) {
  const guide = useConditionGuide();
  const items: { title: string; body: React.ReactNode }[] = [
    ...(pickupStorage
      ? [
          {
            title: 'Collection deadline & storage',
            body: `Collect within five centre working days after your ready notice. Your exact deadline appears in your account and invoice. Late storage is ${formatNaira(pickupStorage.dailyKobo)} per working day per uncollected item, capped at ${formatNaira(pickupStorage.capKobo)}. No extra storage tax. Pay explicitly at collection using wallet, card or one-time transfer; processing charges are disclosed separately. Your wallet is never automatically charged. Contact support to request an extension.`,
          },
        ]
      : []),
    {
      title: 'Starting price',
      body: `This item starts at ${formatNaira(startPriceKobo)}. All bids and payments are in Nigerian Naira. Check the live price and minimum next bid before bidding.`,
    },
    {
      title: 'Item condition',
      body: (
        <>
          {guide.map((grade) => (
            <View key={grade.key} style={s.gradeRow}>
              <ConditionBadge condition={grade.key} />
              <Body style={[s.copy, s.gradeText]}>{grade.meaning}</Body>
            </View>
          ))}
          <Body style={s.copy}>
            Use the condition assigned to this item and read its photos and
            description. Open-box or untested does not mean fully functional.
          </Body>
        </>
      ),
    },
    {
      title: 'Inspection before collection',
      body: `Do not assume that every item has been tested for full functionality. ${COLLECTION_POLICY.inspection}`,
    },
    {
      title: 'Payment',
      body: `Deal bids require sufficient available wallet funds. The required amount is held when your bid is accepted; a confirmed winning bid is paid from your wallet.${fixedPriceAvailable ? ' Buy Now can be paid from your wallet, by card or by bank transfer through the checkout.' : ''}`,
    },
    {
      title: 'Deal fees',
      body: feesUnavailable
        ? 'Deal fees are being refreshed. Review the fee breakdown before bidding.'
        : `Winning deal bids include a ${percent(rules.premiumBps)} service charge and a ${formatNaira(rules.lotFeeKobo)} lot fee, plus ${percent(rules.vatBps)} VAT on those fees. Review the total before confirming your bid.`,
    },
    ...(fixedPriceAvailable
      ? [
          {
            title: 'Buy Now fees',
            body: `The fixed item price has ${percent(FIXED_PRICE_TAX_BPS)} tax added at checkout. No deal service charge or lot fee applies.`,
          },
        ]
      : []),
    {
      title: 'Processing charges',
      body: 'The buyer covers applicable card or transfer processing charges. These are shown before payment.',
    },
    {
      title: 'If you win',
      body: 'Bring your pickup pass and order reference to the collection centre shown above, after payment is confirmed. Check the centre’s opening hours and your collection instructions before travelling. Collection-centre transfers and delivery are not currently offered.',
    },
  ];
  return (
    <View style={n.surface}>
      <Body tone="section" accessibilityRole="header">
        Deal policies
      </Body>
      {items.map((item, index) => (
        <View
          key={item.title}
          style={[s.policy, index === items.length - 1 && s.policyLast]}
        >
          <Body style={s.policyTitle}>{item.title}</Body>
          {typeof item.body === 'string' ? (
            <Body style={s.copy}>{item.body}</Body>
          ) : (
            item.body
          )}
        </View>
      ))}
      <View style={s.returns}>
        <Body style={s.returnsTitle}>
          Check before you leave — no returns after collection
        </Body>
        <Body style={s.copy}>{COLLECTION_POLICY.returns}</Body>
        <Body style={s.copy}>{COLLECTION_POLICY.inspection}</Body>
      </View>
      <Body tone="fine">{COLLECTION_POLICY.rights}</Body>
    </View>
  );
}

const s = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: t.spacing.sm,
    marginTop: t.spacing.sm,
  },
  cell: {
    // Two cards per row on phones, like the website at 360 px.
    flexBasis: '47%',
    flexGrow: 1,
    gap: 6,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: t.radius.control,
    backgroundColor: colors.canvas,
  },
  value: { fontWeight: '600', color: colors.ink },
  tabular: { fontVariant: ['tabular-nums'] },
  badge: { alignSelf: 'flex-start', marginTop: 2 },
  copy: { fontSize: 14, lineHeight: 21, marginTop: 4 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
  badgeGap: { marginTop: 6, marginBottom: 2 },
  strong: { fontWeight: '700' },
  gradeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: t.spacing.sm,
    marginTop: 8,
  },
  gradeText: { flex: 1, marginTop: 0 },
  policy: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  policyLast: { borderBottomWidth: 0 },
  policyTitle: { fontWeight: '700', color: colors.ink },
  // As on the website: a red left rule on the canvas colour.
  returns: {
    marginTop: t.spacing.md,
    padding: 16,
    borderLeftWidth: 3,
    borderLeftColor: colors['outbid-600'],
    borderRadius: t.radius.control,
    backgroundColor: colors.canvas,
    gap: 4,
  },
  returnsTitle: { fontWeight: '700', color: colors.ink },
});
