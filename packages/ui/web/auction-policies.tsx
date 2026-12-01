import { COLLECTION_POLICY } from '@auction-ng/shared';
import {
  DEFAULT_FEE_RULES,
  type FeeRules,
  FIXED_PRICE_TAX_BPS,
} from '@auction-ng/shared/fees';
import { formatNaira } from '@auction-ng/shared/money';
import { ConditionBadge } from './auction';
import { useConditionGuide } from './conditions';
import type { ConditionKey } from '@auction-ng/shared/conditions';

const percent = (bps: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'percent',
    maximumFractionDigits: 2,
  }).format(bps / 10000);
export function AuctionPolicies({
  startPriceKobo,
  rules = DEFAULT_FEE_RULES,
  feesUnavailable = false,
  fixedPriceAvailable,
  pickupStorage,
  condition,
}: {
  /** This item's grade, explained first (2026-12-01). */
  condition?: ConditionKey;
  startPriceKobo: number;
  rules?: FeeRules;
  feesUnavailable?: boolean;
  fixedPriceAvailable: boolean;
  pickupStorage?: { dailyKobo: number; capKobo: number } | null;
}) {
  const guide = useConditionGuide();
  const own = condition && guide.find((g) => g.key === condition);
  return (
    <div className="agn-auction-policies">
      <dl>
        {pickupStorage && (
          <div>
            <dt>Collection deadline & storage</dt>
            <dd>
              Collect within five centre working days after your ready notice.
              Your exact deadline appears in your account and invoice. Late
              storage is {formatNaira(pickupStorage.dailyKobo)} per working day
              per uncollected item, capped at{' '}
              {formatNaira(pickupStorage.capKobo)}. No extra storage tax. Pay
              explicitly at collection using wallet, card or one-time transfer;
              processing charges are disclosed separately. Your wallet is never
              automatically charged. Contact support to request an extension.
            </dd>
          </div>
        )}
        <div>
          <dt>Starting price</dt>
          <dd>
            This item starts at {formatNaira(startPriceKobo)}. All bids and
            payments are in Nigerian Naira. Check the live price and minimum
            next bid before bidding.
          </dd>
        </div>
        <div>
          <dt>Item condition</dt>
          <dd>
            {own && (
              <p className="agn-condition-own">
                <ConditionBadge condition={own.key} />
                <span>
                  <strong>This item is {own.label.toLowerCase()}:</strong>{' '}
                  {own.meaning}
                </span>
              </p>
            )}
            <ul className="agn-condition-guide">
              {guide.map((grade) => (
                <li key={grade.key}>
                  <ConditionBadge condition={grade.key} />
                  <span>{grade.meaning}</span>
                </li>
              ))}
            </ul>
            Use the condition assigned to this item and read its photos and
            description. Open-box or untested does not mean fully functional.
            See the <a href="/help#condition-grades">condition grades</a> and{' '}
            <a href="/terms-of-use">Terms of Use</a>.
          </dd>
        </div>
        <div>
          <dt>Inspection before collection</dt>
          <dd>
            Do not assume that every item has been tested for full
            functionality. {COLLECTION_POLICY.inspection}
          </dd>
        </div>
        <div>
          <dt>Payment</dt>
          <dd>
            Deal bids require sufficient available wallet funds. The required
            amount is held when your bid is accepted; a confirmed winning bid is
            paid from your wallet.{' '}
            {fixedPriceAvailable &&
              'Buy Now can be paid from your wallet, by card or by bank transfer through the checkout.'}
          </dd>
        </div>
        <div>
          <dt>Deal fees</dt>
          <dd>
            {feesUnavailable ? (
              'Deal fees are being refreshed. Review the fee breakdown before bidding.'
            ) : (
              <>
                Winning deal bids include a {percent(rules.premiumBps)} service
                charge and a {formatNaira(rules.lotFeeKobo)} lot fee, plus{' '}
                {percent(rules.vatBps)} VAT on those fees. Review the total
                before confirming your bid.
              </>
            )}
          </dd>
        </div>
        {fixedPriceAvailable && (
          <div>
            <dt>Buy Now fees</dt>
            <dd>
              The fixed item price has {percent(FIXED_PRICE_TAX_BPS)} tax added
              at checkout. No deal service charge or lot fee applies.
            </dd>
          </div>
        )}
        <div>
          <dt>Processing charges</dt>
          <dd>
            The buyer covers applicable card or transfer processing charges.
            These are shown before payment.
          </dd>
        </div>
        <div>
          <dt>If you win</dt>
          <dd>
            Bring your pickup pass and order reference to the collection centre
            shown above, after payment is confirmed. Check the centre’s opening
            hours and your collection instructions before travelling.
            Collection-centre transfers and delivery are not currently offered.
          </dd>
        </div>
      </dl>
      <div className="agn-auction-policy-returns">
        <h3>Check before you leave — no returns after collection</h3>
        <p>{COLLECTION_POLICY.returns}</p>
        <p>{COLLECTION_POLICY.inspection}</p>
      </div>
      <p className="agn-auction-policy-note">{COLLECTION_POLICY.rights}</p>
    </div>
  );
}
