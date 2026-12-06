'use client';
import { useSearchParams } from 'next/navigation';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { BuyerHelp } from './buyer-help';

// Customer service: the same Help home and chat as the floating button, on
// a page of its own. Email links open the conversation straight away
// (support part 3b).
export function CustomerService() {
  const query = useSearchParams();
  const raw = query.get('conversation') ?? '';
  const id = /^[a-f0-9-]{36}$/i.test(raw) ? raw : '';
  return (
    <BuyerPage
      title="Customer service"
      description="Search our help articles, or chat with the assistant and our team."
    >
      <div className="agn-help-page">
        <BuyerHelp key={id} initialId={id} />
      </div>
    </BuyerPage>
  );
}
