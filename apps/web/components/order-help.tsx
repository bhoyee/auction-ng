'use client';
import { MessageCircle } from '@auction-ng/ui/web/icons';
import { useBuyer } from '../lib/session';

// "Need help with this order?" on an invoice (support part 3b). Opens a new
// chat with the order linked, so staff see the invoice card.
export function OrderHelp({ id, number }: { id: string; number: string }) {
  const { tokens } = useBuyer();
  if (!tokens) return null;
  return (
    <section className="agn-order-help" aria-label="Help with this order">
      <div>
        <h2>Need help with this order?</h2>
        <p>Chat with us about {number}. We’ll see the order straight away.</p>
      </div>
      <button
        type="button"
        className="agn-button agn-button--secondary"
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent('auction-ng-open-support', {
              detail: {
                userId: tokens.user.id,
                conversation: '',
                draft: `About my order ${number} (/invoices/${id}): `,
              },
            }),
          )
        }
      >
        <MessageCircle size={18} aria-hidden="true" />
        Chat about this order
      </button>
    </section>
  );
}
