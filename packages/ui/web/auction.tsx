'use client';

import { useEffect, useRef, useState } from 'react';
import { Heart, Check, X, ImageOff, Clock3, Minus, Trophy } from 'lucide-react';
import { formatNaira } from '@auction-ng/shared/money';
import type { databaseValues } from '@auction-ng/shared';
// The schema-free module: cards render on the home page's first view.
import { merchandisingRules } from '@auction-ng/shared/merchandising';
import { countdown, retailDiscountPercent } from '../presentation';
import { useConditionDisplay } from './conditions';
import { motionTokens } from '../motion-tokens';
import { Button } from './button';
import { productImageSource } from './demo-image';

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  tone?:
    | 'neutral'
    | 'brand'
    | 'win'
    | 'outbid'
    | 'like-new'
    | 'open-box'
    | 'damaged'
    | 'untested'
    | 'instant-win';
}) {
  return <span className={`agn-badge agn-badge--${tone}`}>{children}</span>;
}
export type BidStatus = 'Winning' | 'Outbid' | 'Won' | 'Lost';
const bidStatusCopy: Record<BidStatus, string> = {
  Winning: 'You are winning this deal',
  Outbid: 'You have been outbid',
  Won: 'You won this deal',
  Lost: 'Another buyer won this deal',
};
/**
 * The signed-in buyer's own position, shown on the item photo (owner
 * decision 2026-11-22). Keyed by status so a change replays the one-off
 * pulse; reduced motion turns the pulse off.
 */
export function BidStatusPill({
  status,
  className = '',
}: {
  status: BidStatus;
  className?: string;
}) {
  const Icon =
    status === 'Outbid'
      ? X
      : status === 'Lost'
        ? Minus
        : status === 'Won'
          ? Trophy
          : Check;
  return (
    <span
      key={status}
      role="status"
      aria-label={bidStatusCopy[status]}
      className={`agn-bid-status agn-bid-status--${status.toLowerCase()} ${className}`.trim()}
    >
      {status === 'Outbid' ? 'Outbid!' : status}
      <span className="agn-bid-status-icon" aria-hidden="true">
        <Icon size={18} strokeWidth={2.75} />
      </span>
    </span>
  );
}
export function LivePill() {
  return (
    <span className="agn-live">
      <span aria-hidden="true" />
      Live
    </span>
  );
}
/**
 * "−60%" below the retail estimate (owner decision 2026-11-14). Callers pass
 * no price while the live price is unconfirmed, so a stale saving never shows.
 */
export function DiscountBadge({
  priceKobo,
  retailKobo,
}: {
  priceKobo: number | undefined;
  retailKobo: number | undefined;
}) {
  if (priceKobo === undefined || retailKobo === undefined) return null;
  const percent = retailDiscountPercent(priceKobo, retailKobo);
  if (percent === undefined) return null;
  return (
    <span
      className="agn-badge agn-discount-badge"
      aria-label={`${percent}% below retail estimate`}
    >
      −{percent}%
    </span>
  );
}
export function ConditionBadge({
  condition,
}: {
  condition: (typeof databaseValues.lotConditions)[number];
}) {
  // Label and colour follow Lot setup (owner decision 2026-11-13).
  const display = useConditionDisplay(condition);
  return (
    <span className="agn-badge" style={display.style}>
      {display.label}
    </span>
  );
}

export function Price({
  kobo,
  label,
  flash = true,
}: {
  kobo: number;
  label?: string;
  flash?: boolean;
}) {
  const previous = useRef(kobo);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (previous.current === kobo) return;
    previous.current = kobo;
    if (!flash) return;
    setChanged(true);
    const timer = setTimeout(() => setChanged(false), motionTokens.flash);
    return () => clearTimeout(timer);
  }, [kobo, flash]);
  return (
    <span
      className={`agn-price${changed ? ' agn-price--changed' : ''}`}
      aria-label={label ? `${label} ${formatNaira(kobo)}` : undefined}
    >
      <NairaText value={formatNaira(kobo)} />
    </span>
  );
}

export function NairaText({ value }: { value: string }) {
  return (
    <span>
      {value.split(/(\d+)/).map((part, index) =>
        /^\d+$/.test(part) ? (
          <span className="agn-numeric-digits" key={index}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </span>
  );
}

/** Pass a server-offset clock; the component never guesses network freshness. */
export function Countdown({
  paused = false,
  endsAt,
  serverNow,
  live = true,
  showSeconds = false,
  segmented = false,
  detail = false,
}: {
  paused?: boolean;
  endsAt: number;
  serverNow: number;
  live?: boolean;
  showSeconds?: boolean;
  segmented?: boolean;
  detail?: boolean;
}) {
  if (!live)
    return (
      <span className="agn-countdown" role="status">
        Reconnecting…
      </span>
    );
  if (paused)
    return (
      <span className="agn-countdown" role="status">
        Paused by GiddyDeal
      </span>
    );
  const state = countdown(endsAt, serverNow, { showSeconds });
  return (
    <span
      className={`agn-countdown${segmented ? ' agn-countdown--segmented' : ''}${endsAt - serverNow > 0 && endsAt - serverNow <= merchandisingRules.closingWindowMs ? ' agn-countdown--closing' : ''}${state.urgent ? ' agn-countdown--urgent' : ''}${endsAt - serverNow > 0 && endsAt - serverNow < 60000 ? ' agn-countdown--final' : ''}`}
      aria-label={state.label}
    >
      {segmented && endsAt > serverNow ? (
        state.segments.map(({ value, unit }) => (
          <span className="agn-countdown-segment" key={unit} aria-hidden="true">
            {detail ? (
              <>
                <strong>{String(value).padStart(2, '0')}</strong>
                <small>
                  {
                    (
                      { d: 'Days', h: 'Hours', m: 'Mins', s: 'Secs' } as Record<
                        string,
                        string
                      >
                    )[unit]
                  }
                </small>
              </>
            ) : (
              <>
                {value}
                {unit}
              </>
            )}
          </span>
        ))
      ) : (
        <>
          <Clock3 size={14} aria-hidden="true" />
          {state.text}
        </>
      )}
    </span>
  );
}

export type LotCardProps = {
  title: string;
  reference: string;
  condition: (typeof databaseValues.lotConditions)[number];
  priceKobo: number;
  retailKobo?: number;
  endsAt: number;
  serverNow: number;
  live: boolean;
  paused?: boolean;
  instantWin?: boolean;
  fixedPriceKobo?: number | null;
  startingPrice?: boolean;
  priceNotice?: string;
  allowOpenWhileStale?: boolean;
  image?: { src: string; alt: string };
  status?: BidStatus;
  watched: boolean;
  onWatch: () => void;
  onOpen: () => void;
  onBid?: () => void;
  /** Instant Win listing: the action buys at the fixed price instead of bidding. */
  buyNow?: boolean;
  /** The lot's readable address: title and photo become real links. */
  href?: string;
  bidCount?: number;
  location?: string;
  secondImage?: string;
};

export function LotCard({
  title,
  reference,
  condition,
  priceKobo,
  retailKobo,
  endsAt,
  serverNow,
  live,
  paused = false,
  instantWin = false,
  fixedPriceKobo,
  startingPrice = false,
  priceNotice = '',
  allowOpenWhileStale = false,
  image,
  status,
  watched,
  onWatch,
  onOpen,
  onBid,
  buyNow = false,
  secondImage,
  href,
}: LotCardProps) {
  // A real link (for search engines, new tabs and copy link); a plain click
  // still opens the lot in the app, as before.
  const follow = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    e.preventDefault();
    onOpen();
  };
  const [failedImage, setFailedImage] = useState<string>();
  const [failedSecondary, setFailedSecondary] = useState<string>();
  return (
    <article className="agn-lot">
      <div className="agn-lot-photo">
        {href ? (
          <a
            className="agn-lot-photo-link"
            href={href}
            onClick={follow}
            aria-label={`View ${title}`}
          />
        ) : (
          <button
            type="button"
            className="agn-lot-photo-link"
            onClick={onOpen}
            aria-label={`View ${title}`}
          />
        )}
        {image && failedImage !== image.src ? (
          <img
            src={productImageSource(image.src)}
            alt={image.alt}
            width={320}
            height={320}
            loading="lazy"
            decoding="async"
            onError={() => setFailedImage(image.src)}
          />
        ) : (
          <div className="agn-photo-pending">
            <ImageOff size={24} strokeWidth={1.75} aria-hidden="true" />
            <span>Photo pending</span>
          </div>
        )}
        {secondImage && failedSecondary !== secondImage && (
          <img
            className="agn-lot-secondary-photo"
            src={productImageSource(secondImage)}
            onError={() => setFailedSecondary(secondImage)}
            alt={`${title}, another view`}
            width={320}
            height={240}
            loading="lazy"
          />
        )}
        <div className="agn-lot-badges">
          <ConditionBadge condition={condition} />
          <DiscountBadge
            priceKobo={live || startingPrice ? priceKobo : undefined}
            retailKobo={retailKobo}
          />
          {fixedPriceKobo !== null &&
          fixedPriceKobo !== undefined &&
          Number.isSafeInteger(fixedPriceKobo) &&
          fixedPriceKobo > 0 ? (
            <span
              className="agn-fixed-price-badge"
              aria-label={`Instant win price ${formatNaira(fixedPriceKobo)}, tax added at checkout`}
              title="Fixed item price; tax added at checkout"
            >
              <Trophy size={14} aria-hidden="true" />
              <NairaText value={formatNaira(fixedPriceKobo)} />
            </span>
          ) : instantWin ? (
            <Badge tone="instant-win">Instant win</Badge>
          ) : null}
        </div>
        {status && (
          <div className="agn-lot-status">
            <BidStatusPill status={status} />
          </div>
        )}
        <Button
          variant="secondary"
          className="agn-watch"
          aria-label={`${watched ? 'Unwatch' : 'Watch'} ${title}`}
          aria-pressed={watched}
          onClick={onWatch}
        >
          <Heart
            size={20}
            strokeWidth={1.75}
            fill={watched ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
        </Button>
        <div className="agn-lot-image-timer">
          <Countdown
            paused={paused}
            endsAt={endsAt}
            serverNow={serverNow}
            live={startingPrice ? serverNow > 0 : live}
            showSeconds
            segmented
          />
        </div>
      </div>
      <div className="agn-lot-body">
        <p className="agn-reference">{reference}</p>
        {href ? (
          <a className="agn-lot-title" href={href} onClick={follow}>
            {title}
          </a>
        ) : (
          <button type="button" className="agn-lot-title" onClick={onOpen}>
            {title}
          </button>
        )}
        <div className="agn-lot-pricing">
          {live || startingPrice ? (
            <Price
              kobo={priceKobo}
              label={startingPrice ? 'Starting bid' : undefined}
            />
          ) : (
            <span className="agn-hint">Updating price…</span>
          )}
          {retailKobo !== undefined && (
            <span
              className="agn-retail"
              aria-label="Retail estimate"
              title="Estimated retail price; final deal prices vary"
            >
              <s>
                <NairaText value={formatNaira(retailKobo)} />
              </s>
            </span>
          )}
        </div>
        {startingPrice && priceNotice && (
          <p className="agn-hint">{priceNotice}</p>
        )}
        <Button
          variant="success"
          onClick={onBid ?? onOpen}
          disabled={paused || (!live && !startingPrice && !allowOpenWhileStale)}
        >
          {paused
            ? buyNow
              ? 'Buy Now paused'
              : 'Bidding paused'
            : live || startingPrice || allowOpenWhileStale
              ? buyNow
                ? 'Buy now'
                : 'Bid now'
              : 'Reconnecting…'}
        </Button>
      </div>
    </article>
  );
}

export function LotCardSkeleton() {
  return (
    <div
      className="agn-lot agn-lot-skeleton"
      role="status"
      aria-label="Loading lot"
    >
      <div className="agn-skeleton-photo" />
      <div className="agn-lot-body">
        <span className="agn-skeleton-line" />
        <span className="agn-skeleton-line" />
        <span className="agn-skeleton-price" />
      </div>
    </div>
  );
}
