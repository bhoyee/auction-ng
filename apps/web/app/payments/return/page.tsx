import { buyerResourceIdSchema } from '@auction-ng/shared/buyer-schemas';
import { PrivateGate } from '../../../components/private-gate';
import { PaymentReturn } from '../../../components/private-screens';
import { AppPaymentReturn } from '../../../components/app-payment-return';

const one = (value: string | string[] | undefined) =>
  typeof value === 'string' ? value : undefined;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const id = buyerResourceIdSchema.safeParse(one(params.id));
  const kind = one(params.kind);
  // Wallet checkouts started in the app go back to the app. The link is
  // built only from a checked id and a fixed kind, never from raw input.
  if (
    one(params.app) === '1' &&
    id.success &&
    (kind === 'wallet' || kind === 'wallet_transfer')
  ) {
    const link = new URL('giddydeal://wallet');
    link.searchParams.set('payment', id.data);
    link.searchParams.set('kind', kind);
    if (one(params.cancelled) === '1') link.searchParams.set('cancelled', '1');
    return <AppPaymentReturn link={link.href} />;
  }
  return (
    <PrivateGate title="Checking payment">
      <PaymentReturn />
    </PrivateGate>
  );
}
