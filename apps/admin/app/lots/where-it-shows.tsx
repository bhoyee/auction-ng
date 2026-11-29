'use client';
import { useState } from 'react';
import type { LotEditor } from '@auction-ng/shared';
import { ApiError } from '@auction-ng/api-client/auth';
import type { createCatalogueClient } from '@auction-ng/api-client';
import type { LotsClient } from '@auction-ng/api-client/lots';
import { Button } from '@auction-ng/ui/web/button';
import { CalendarClock, CalendarOff } from '@auction-ng/ui/web/icons';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Select } from '@auction-ng/ui/web/select';
import { Input } from '@auction-ng/ui/web/input';

type Catalogue = ReturnType<typeof createCatalogueClient>;

/**
 * Where a lot shows to buyers (owner decision 2026-11-14): Top deals, and
 * Upcoming either with a go-live time (Schedule) or "Coming soon, date to be
 * announced" (view and watch only). For staff who can publish.
 */
export function WhereItShows({
  editor,
  client,
  catalogue,
  blocking,
  dirty,
  run,
  onEditor,
  onSchedule,
  onUnschedule,
}: {
  editor: LotEditor | undefined;
  client: LotsClient;
  catalogue: Catalogue;
  /** Hard rules still open in Ready to publish. */
  blocking: number;
  /** Unsaved form changes: they are saved before a change here. */
  dirty: boolean;
  /** The form's one-at-a-time queue (autosave, photos, buttons). */
  run: (task: () => Promise<void>) => Promise<void>;
  onEditor: (editor: LotEditor) => void;
  onSchedule: () => void;
  /** Scheduled → Coming soon (no date); pre-bids are released. */
  onUnschedule?: (reason: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<'top' | 'soon'>();
  const [unscheduling, setUnscheduling] = useState(false);
  // Show the choice at once; it falls back if the save is refused.
  const [wantTop, setWantTop] = useState<boolean>();
  const [wantSoon, setWantSoon] = useState<boolean>();
  const [error, setError] = useState('');
  const [order, setOrder] = useState(String(editor?.topDealOrder ?? 0));
  const stage = editor?.stage;
  const featurable =
    stage === 'draft' || stage === 'scheduled' || stage === 'live';

  const explain = (failure: unknown, fallback: string) =>
    failure instanceof ApiError && failure.status === 403
      ? 'Your role can’t change where lots show. Ask an admin.'
      : failure instanceof ApiError && failure.detail
        ? failure.detail
        : failure instanceof ApiError && failure.status === 409
          ? 'Someone else changed this lot, or it can’t be shown there now. Reload the page and try again.'
          : fallback;

  function setTopDeal(isTopDeal: boolean, topDealOrder: number) {
    if (!editor) return;
    setBusy('top');
    setWantTop(isTopDeal);
    setError('');
    void run(async () => {
      try {
        // The version this form loaded: if someone else saved since, this
        // is refused instead of quietly taking their version.
        await catalogue.editTopDeal(editor.id, {
          isTopDeal,
          topDealOrder,
          expectedUpdatedAt: editor.updatedAt,
        });
        onEditor(await client.editor(editor.id));
      } catch (failure) {
        setError(explain(failure, 'Top deals didn’t save. Try again.'));
      } finally {
        setBusy(undefined);
        setWantTop(undefined);
      }
    });
  }

  function setComingSoon(comingSoon: boolean) {
    if (!editor) return;
    setBusy('soon');
    setWantSoon(comingSoon);
    setError('');
    void run(async () => {
      try {
        onEditor(
          await client.comingSoon(editor.id, {
            comingSoon,
            expectedUpdatedAt: editor.updatedAt,
            idempotencyKey: crypto.randomUUID(),
          }),
        );
      } catch (failure) {
        setError(explain(failure, 'Upcoming didn’t save. Try again.'));
      } finally {
        setBusy(undefined);
        setWantSoon(undefined);
      }
    });
  }

  if (!editor)
    return (
      <section
        className="lv-lots-card lv-lot-section"
        aria-labelledby="where-h"
      >
        <header>
          <h2 id="where-h">Where it shows</h2>
        </header>
        <p className="lv-lot-hint">
          Save the draft first, then choose Top deals or Upcoming.
        </p>
      </section>
    );

  const orderNumber = Math.max(0, Math.min(9999, Number(order) || 0));
  return (
    <section className="lv-lots-card lv-lot-section" aria-labelledby="where-h">
      <header>
        <h2 id="where-h">Where it shows</h2>
      </header>
      <div className="lv-lot-where">
        <h3>Top deals</h3>
        <label className="lv-lot-where-check">
          <input
            type="checkbox"
            checked={wantTop ?? editor.isTopDeal}
            disabled={!featurable || !!busy || dirty}
            onChange={(e) => setTopDeal(e.target.checked, orderNumber)}
          />
          <span>
            Feature in Top deals
            <small>
              {dirty
                ? 'Save your changes first.'
                : stage === 'live'
                  ? 'Shows in Top deals while it’s live.'
                  : 'Shows in Top deals once it’s live.'}
            </small>
          </span>
        </label>
        {(wantTop ?? editor.isTopDeal) && (
          <div className="lv-lot-where-order">
            <label htmlFor="top-order">Display order</label>
            <input
              id="top-order"
              className="agn-input"
              inputMode="numeric"
              value={order}
              disabled={!!busy}
              onChange={(e) => setOrder(e.target.value.replace(/\D/g, ''))}
            />
            <Button
              variant="secondary"
              size="small"
              busy={busy === 'top'}
              disabled={orderNumber === editor.topDealOrder || dirty}
              onClick={() => setTopDeal(true, orderNumber)}
            >
              Save order
            </Button>
          </div>
        )}
      </div>
      <div className="lv-lot-where">
        <h3>Upcoming</h3>
        {stage === 'draft' ? (
          <>
            <label className="lv-lot-where-check">
              <input
                type="checkbox"
                checked={wantSoon ?? editor.comingSoon}
                disabled={
                  !!busy || dirty || (!editor.comingSoon && blocking > 0)
                }
                onChange={(e) => setComingSoon(e.target.checked)}
              />
              <span>
                Coming soon, date to be announced
                <small>
                  {editor.comingSoon
                    ? 'Buyers see it in Upcoming and can watch it. No pre-bids until you set a time.'
                    : dirty
                      ? 'Save your changes first.'
                      : blocking > 0
                        ? `Finish the ${blocking} ${blocking === 1 ? 'item' : 'items'} in Ready to publish first.`
                        : 'Show it in Upcoming without a date. Buyers can watch it; no pre-bids.'}
                </small>
              </span>
            </label>
            <Button
              variant="secondary"
              size="small"
              disabled={!!busy || blocking > 0}
              onClick={onSchedule}
            >
              <CalendarClock size={16} aria-hidden="true" /> Set a go-live time
            </Button>
            <p className="lv-lot-hint">
              {blocking > 0 ? (
                <>
                  Finish the {blocking} {blocking === 1 ? 'item' : 'items'} in{' '}
                  <a href="#ready-h">Ready to publish</a> to set a go-live time.
                </>
              ) : editor.comingSoon ? (
                'Setting a time opens pre-bids with a countdown to go-live.'
              ) : (
                'Pick a time to schedule it, with pre-bids and a countdown.'
              )}
            </p>
          </>
        ) : stage === 'scheduled' ? (
          <>
            <p className="lv-lot-hint">
              Scheduled: buyers see it in Upcoming, with its go-live time and
              pre-bids, until it goes live.
            </p>
            <div className="lv-lot-where-actions">
              <Button
                variant="secondary"
                size="small"
                disabled={!!busy}
                onClick={onSchedule}
              >
                <CalendarClock size={16} aria-hidden="true" /> Change go-live
                time
              </Button>
              {onUnschedule && (
                <Button
                  variant="secondary"
                  size="small"
                  disabled={!!busy || dirty}
                  onClick={() => setUnscheduling(true)}
                >
                  <CalendarOff size={16} aria-hidden="true" /> Move to Coming
                  soon (no date)
                </Button>
              )}
            </div>
            <p className="lv-lot-hint">
              {dirty
                ? 'Save your changes first.'
                : editor.hasBids
                  ? 'Changing the time or moving it to Coming soon cancels its pre-bids, releases the reserved funds and emails those buyers.'
                  : 'No pre-bids yet.'}
            </p>
            {unscheduling && onUnschedule && (
              <UnscheduleDialog
                lotNumber={editor.lotNumber}
                hasPreBids={editor.hasBids}
                onClose={() => setUnscheduling(false)}
                onConfirm={async (reason) => {
                  await onUnschedule(reason);
                  setUnscheduling(false);
                }}
              />
            )}
          </>
        ) : (
          <p className="lv-lot-hint">
            Only drafts and scheduled lots show in Upcoming.
          </p>
        )}
      </div>
      {error && (
        <p className="lv-lots-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const UNSCHEDULE_REASONS = [
  'Delivery or stock date not confirmed',
  'Item needs more checks before sale',
  'Listing details need fixing',
];

/** Confirms moving a scheduled lot back to Coming soon (2026-11-29). */
function UnscheduleDialog({
  lotNumber,
  hasPreBids,
  onClose,
  onConfirm,
}: {
  lotNumber: string;
  hasPreBids: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState(UNSCHEDULE_REASONS[0] ?? '');
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const text = reason === 'Other' ? other.trim() : reason;
  return (
    <Dialog
      open
      onClose={busy ? () => undefined : onClose}
      title={`Move ${lotNumber} to Coming soon?`}
    >
      <form
        className="lv-lots-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.length < 5) {
            setError('Give a reason of at least 5 characters.');
            return;
          }
          setBusy(true);
          setError('');
          void onConfirm(text)
            .catch((failure: unknown) =>
              setError(
                failure instanceof ApiError && failure.detail
                  ? failure.detail
                  : 'It didn’t move. Reload the lot and try again.',
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <p>
          The go-live time is removed and it shows in Upcoming as “Coming soon,
          date to be announced”. Buyers can still watch it; pre-bids close until
          you set a new time.
          {hasPreBids &&
            ' Every pre-bid on it is cancelled, the reserved funds are released straight away and those buyers get an email.'}
        </p>
        <Select
          label="Reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        >
          {[...UNSCHEDULE_REASONS, 'Other'].map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
        {reason === 'Other' && (
          <Input
            label="Tell us why"
            value={other}
            maxLength={200}
            onChange={(e) => setOther(e.target.value)}
          />
        )}
        {error && (
          <p className="lv-lots-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-lots-dialog-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            Keep it scheduled
          </Button>
          <Button type="submit" busy={busy}>
            Move to Coming soon
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
