'use client';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { Headphones } from '@auction-ng/ui/web/icons';
import { NotificationCount } from '@auction-ng/ui/web/notification-count';
import { useBuyer } from '../lib/session';

const Chat = dynamic(
  () => import('./buyer-help').then((module) => module.BuyerHelp),
  {
    ssr: false,
    loading: () => <p role="status">Opening help…</p>,
  },
);

export function SupportChat({ unread }: { unread?: number }) {
  const { tokens } = useBuyer();
  return tokens ? (
    <SignedInSupport
      key={tokens.user.id}
      userId={tokens.user.id}
      unread={unread}
    />
  ) : null;
}
function SignedInSupport({
  userId,
  unread,
}: {
  userId: string;
  unread?: number;
}) {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [conversation, setConversation] = useState('');
  const [newRequest, setNewRequest] = useState(0);
  const [draft, setDraft] = useState('');
  const panel = useRef<HTMLElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  function open(id?: string, text = '') {
    setDraft(text);
    if (id === '') setNewRequest((value) => value + 1);
    if (id !== undefined) setConversation(id);
    setMounted(true);
    setVisible(true);
  }
  function close() {
    setVisible(false);
    launcher.current?.focus();
  }
  useEffect(() => {
    const receive = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (
        detail &&
        typeof detail === 'object' &&
        'userId' in detail &&
        detail.userId === userId &&
        'conversation' in detail &&
        typeof detail.conversation === 'string' &&
        (!detail.conversation || /^[a-f0-9-]{36}$/i.test(detail.conversation))
      )
        open(
          detail.conversation,
          'draft' in detail && typeof detail.draft === 'string'
            ? detail.draft.slice(0, 400)
            : '',
        );
    };
    window.addEventListener('auction-ng-open-support', receive);
    return () => window.removeEventListener('auction-ng-open-support', receive);
  }, [userId]);
  useEffect(() => {
    if (visible) panel.current?.focus();
  }, [visible]);
  // Not on sign-in pages, while a payment is being confirmed, or on the
  // Customer service page, which already shows the same chat.
  if (
    ['/sign-in', '/sign-up', '/forgot-password', '/customer-service'].includes(
      pathname,
    ) ||
    pathname.startsWith('/payments/')
  )
    return null;
  return (
    <>
      <button
        type="button"
        ref={launcher}
        className="agn-button agn-button--primary agn-support-launcher"
        onClick={() => (visible ? close() : open())}
        aria-label={
          visible
            ? 'Minimise support chat'
            : unread
              ? `Open support chat, ${unread} new ${unread === 1 ? 'reply' : 'replies'}`
              : 'Open support chat'
        }
        aria-expanded={visible}
        aria-controls="auction-ng-support-chat"
      >
        <Headphones size={22} aria-hidden="true" />
        <span>Need help?</span>
        {!visible && <NotificationCount count={unread} />}
      </button>
      {mounted && (
        <section
          ref={panel}
          id="auction-ng-support-chat"
          role="dialog"
          aria-label="GiddyDeal support chat"
          tabIndex={-1}
          hidden={!visible}
          className="agn-support-popup"
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !document.querySelector('dialog[open]')
            ) {
              event.preventDefault();
              close();
            }
          }}
        >
          <div className="agn-support-popup-body">
            <Chat
              key={userId + ':' + conversation + ':' + newRequest}
              popup
              initialId={conversation}
              startNew={!conversation && newRequest > 0}
              draft={draft}
              onClose={close}
            />
          </div>
        </section>
      )}
    </>
  );
}
