import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { Unsubscribe } from '../../components/unsubscribe';

export const metadata = {
  title: 'Unsubscribe | GiddyDeal',
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { t } = await searchParams;
  return (
    <BuyerPage narrow title="Email choices">
      <Unsubscribe token={typeof t === 'string' ? t : ''} />
    </BuyerPage>
  );
}
