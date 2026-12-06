'use client';
import { useEffect, useState } from 'react';
import type { createSupportClient } from '@auction-ng/api-client/support';
import {
  formatNaira,
  splitSupportText,
  supportCardKey,
  type SupportAttachment,
  type SupportCard,
  type SupportCardRef,
} from '@auction-ng/shared';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { saveSupportFile } from '@auction-ng/ui/web/support-files';
import {
  BookOpen,
  Download,
  FileText,
  Landmark,
  PackageCheck,
  Wallet,
} from '@auction-ng/ui/web/icons';

// Message pieces for Support › Inbox (part 2b, 2026-12-06): clickable links,
// cards for our own links, image previews with a viewer, and PDFs that only
// download.

type Client = ReturnType<typeof createSupportClient>;
const buyerUrl = process.env.NEXT_PUBLIC_BUYER_URL || 'http://localhost:3300';
const lagosEnd = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Message text with http(s) links made clickable; other sites named. */
export function MessageText({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, n) => (
        <p key={n}>
          {splitSupportText(line).map((part, i) =>
            part.type === 'text' ? (
              part.text
            ) : (
              <a
                key={i}
                href={
                  part.href.startsWith('/') ? buyerUrl + part.href : part.href
                }
                target="_blank"
                rel="noopener noreferrer nofollow"
                title={part.site ? `Opens ${part.site}` : undefined}
              >
                {part.text}
                {part.site && (
                  <span className="lv-sp-link-site"> ({part.site})</span>
                )}
              </a>
            ),
          )}
        </p>
      ))}
    </>
  );
}

// Cards are built fresh for the buyer, but not on every render: keep each
// answer for half a minute.
const cardCache = new Map<string, { at: number; card: SupportCard }>();
const CARD_TTL = 30_000;

export function LinkCards({
  client,
  conversationId,
  refs,
  version,
}: {
  client: Client;
  conversationId: string;
  refs: SupportCardRef[];
  /** Bumps when the conversation changes, to refresh prices. */
  version: number;
}) {
  const key = refs.map(supportCardKey).join(',');
  const [cards, setCards] = useState<SupportCard[] | null>(() => {
    const hits = refs.map((r) => {
      const hit = cardCache.get(conversationId + ':' + supportCardKey(r));
      return hit && Date.now() - hit.at < CARD_TTL ? hit.card : null;
    });
    return hits.every((c): c is SupportCard => c !== null) ? hits : null;
  });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!refs.length) return;
    let active = true;
    void client
      .cards(conversationId, refs)
      .then((page) => {
        const now = Date.now();
        page.items.forEach((card, i) => {
          const ref = refs[i];
          if (ref)
            cardCache.set(conversationId + ':' + supportCardKey(ref), {
              at: now,
              card,
            });
        });
        if (active) {
          setCards(page.items);
          setFailed(false);
        }
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
    // `key` stands for refs.
  }, [client, conversationId, key, version]);
  if (!refs.length) return null;
  if (!cards)
    return failed ? null : (
      <div className="lv-sp-lcards" aria-busy="true">
        {refs.map((r) => (
          <span key={supportCardKey(r)} className="lv-sp-lcard is-loading" />
        ))}
      </div>
    );
  return (
    <div className="lv-sp-lcards">
      {cards.map((card, i) => (
        <Card key={card.ref + i} card={card} />
      ))}
    </div>
  );
}

const positionLabel = {
  winning: 'Buyer is winning',
  outbid: 'Buyer was outbid',
  won: 'Buyer won',
  lost: 'Buyer didn’t win',
} as const;

function Card({ card }: { card: SupportCard }) {
  if (card.type === 'missing')
    return (
      <div className="lv-sp-lcard is-missing">
        This link can’t be shown. It may have been removed.
      </div>
    );
  if (card.type === 'wallet')
    return (
      <a
        className="lv-sp-lcard"
        href={buyerUrl + card.path}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="lv-sp-lcard-icon" aria-hidden>
          <Wallet size={20} />
        </span>
        <span className="lv-sp-lcard-body">
          <b>Buyer’s wallet</b>
          <span className="lv-sp-lcard-meta">
            <span className="lv-sp-num">{formatNaira(card.availableKobo)}</span>{' '}
            available
            {card.heldKobo > 0 && (
              <>
                {' · '}
                <span className="lv-sp-num">
                  {formatNaira(card.heldKobo)}
                </span>{' '}
                reserved
              </>
            )}
          </span>
        </span>
      </a>
    );
  // Part 3a: cards the assistant attaches.
  if (card.type === 'article')
    return (
      <a
        className="lv-sp-lcard"
        href={buyerUrl + card.path}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="lv-sp-lcard-icon" aria-hidden>
          <BookOpen size={20} />
        </span>
        <span className="lv-sp-lcard-body">
          <b>{card.title}</b>
          <span className="lv-sp-lcard-meta">Help article</span>
        </span>
      </a>
    );
  if (card.type === 'transfer')
    return (
      <div className="lv-sp-lcard">
        <span className="lv-sp-lcard-icon" aria-hidden>
          <Landmark size={20} />
        </span>
        <span className="lv-sp-lcard-body">
          <b>
            Transfer of{' '}
            <span className="lv-sp-num">{formatNaira(card.amountKobo)}</span>
          </b>
          <span className="lv-sp-lcard-meta">
            Received {lagosEnd.format(new Date(card.receivedAt))}
            {card.entry ? ` · ${card.entry}` : ''}
          </span>
          <span
            className="lv-sp-lcard-status"
            data-position={card.credited ? 'winning' : 'outbid'}
          >
            {card.credited ? 'In the wallet' : 'Not in the wallet yet'}
          </span>
        </span>
      </div>
    );
  if (card.type === 'pickup')
    return (
      <a
        className="lv-sp-lcard"
        href={buyerUrl + card.path}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="lv-sp-lcard-icon" aria-hidden>
          <PackageCheck size={20} />
        </span>
        <span className="lv-sp-lcard-body">
          <b>Pickup for {card.invoiceNumber}</b>
          <span className="lv-sp-lcard-meta">
            {card.hub}
            {' · '}
            {card.slotAt
              ? lagosEnd.format(new Date(card.slotAt))
              : 'No time chosen yet'}
          </span>
        </span>
      </a>
    );
  if (card.type === 'invoice')
    return (
      <a
        className="lv-sp-lcard"
        href={buyerUrl + card.path}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="lv-sp-lcard-icon" aria-hidden>
          <FileText size={20} />
        </span>
        <span className="lv-sp-lcard-body">
          <b>Invoice {card.number}</b>
          <span className="lv-sp-lcard-meta">
            <span className="lv-sp-num">{formatNaira(card.totalKobo)}</span> ·{' '}
            {card.status.replace(/_/g, ' ')}
          </span>
        </span>
      </a>
    );
  return (
    <a
      className="lv-sp-lcard"
      href={buyerUrl + card.path}
      target="_blank"
      rel="noopener noreferrer"
    >
      {card.imageUrl ? (
        <img className="lv-sp-lcard-photo" src={card.imageUrl} alt="" />
      ) : (
        <span className="lv-sp-lcard-photo" aria-hidden />
      )}
      <span className="lv-sp-lcard-body">
        <b>{card.title}</b>
        <span className="lv-sp-lcard-meta">
          {card.state === 'live'
            ? 'Current bid '
            : card.state === 'upcoming'
              ? 'Starts at '
              : 'Final price '}
          <span className="lv-sp-num">{formatNaira(card.priceKobo)}</span>
          {' · '}
          {card.state === 'live'
            ? `ends ${lagosEnd.format(new Date(card.endAt))}`
            : card.state === 'upcoming'
              ? 'upcoming'
              : 'ended'}
        </span>
        {card.position && (
          <span className="lv-sp-lcard-status" data-position={card.position}>
            {positionLabel[card.position]}
          </span>
        )}
      </span>
    </a>
  );
}

function PrivatePreview({
  id,
  client,
  onOpen,
}: {
  id: string;
  client: Client;
  onOpen: () => void;
}) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = '';
    let active = true;
    void client
      .attachment(id, 'thumb')
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, client]);
  if (failed)
    return <span className="lv-sp-image is-failed">Image unavailable</span>;
  return src ? (
    <button type="button" className="lv-sp-image-button" onClick={onOpen}>
      <img
        className="lv-sp-image"
        src={src}
        alt="Image from the chat. Open full size."
      />
    </button>
  ) : (
    <span className="lv-sp-image is-loading" aria-label="Loading image" />
  );
}

function Viewer({
  id,
  client,
  onClose,
}: {
  id: string;
  client: Client;
  onClose: () => void;
}) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    let active = true;
    void client
      .attachment(id)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, client]);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Image from the chat"
      presentation="photo"
    >
      {src ? (
        <img
          className="lv-sp-viewer"
          src={src}
          alt="Image from the chat, full size"
        />
      ) : (
        <p role="status">Loading image…</p>
      )}
    </Dialog>
  );
}

const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function Attachments({
  client,
  files,
}: {
  client: Client;
  files: SupportAttachment[];
}) {
  const [open, setOpen] = useState('');
  const [error, setError] = useState('');
  if (!files.length) return null;
  return (
    <div className="lv-sp-files">
      {files.map((file) =>
        file.mime === 'application/pdf' ? (
          <button
            key={file.id}
            type="button"
            className="lv-sp-file"
            onClick={() => {
              setError('');
              void client
                .attachment(file.id)
                .then((blob) =>
                  saveSupportFile(blob, file.name ?? 'document.pdf'),
                )
                .catch(() => setError('The file didn’t download. Try again.'));
            }}
          >
            <FileText size={18} aria-hidden />
            <span>
              <b>{file.name ?? 'document.pdf'}</b>
              <small>PDF · {sizeLabel(file.bytes)}</small>
            </span>
            <Download size={16} aria-label="Download" />
          </button>
        ) : (
          <PrivatePreview
            key={file.id}
            id={file.id}
            client={client}
            onOpen={() => setOpen(file.id)}
          />
        ),
      )}
      {error && (
        <small className="lv-sp-error" role="alert">
          {error}
        </small>
      )}
      {open && <Viewer id={open} client={client} onClose={() => setOpen('')} />}
    </div>
  );
}
