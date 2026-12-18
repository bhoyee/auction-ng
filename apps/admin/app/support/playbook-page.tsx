'use client';
import { useMemo, useState } from 'react';
import {
  searchSupportGuides,
  supportCategories,
  supportCategoryLabels,
  supportGuide,
  supportGuideIds,
  type SupportCategory,
  type SupportGuideId,
} from '@auction-ng/shared';
import { Search } from '@auction-ng/ui/web/icons';

// Support › Playbook (owner-approved 2026-12-17): one short guide per common
// problem. The text lives in packages/shared/src/support-playbook.ts, so it
// changes only through a normal update, never from the portal.

export const isGuideId = (value: string): value is SupportGuideId =>
  (supportGuideIds as readonly string[]).includes(value);

export function PlaybookPage({
  guide,
  onOpen,
}: {
  guide: string;
  onOpen: (id: SupportGuideId | '') => void;
}) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<SupportCategory | ''>('');
  const found = useMemo(
    () => searchSupportGuides(q, category || undefined),
    [q, category],
  );
  const open = isGuideId(guide) ? supportGuide(guide) : null;

  return (
    <section className="lv-sp-replies-page lv-sp-pb" aria-label="Playbook">
      <div className="lv-sp-replies-head">
        <p>
          What to check and what to do for the problems buyers raise most. The
          ticket check beside each ticket links straight to the right guide.
        </p>
      </div>
      <div className="lv-sp-pb-layout">
        <div
          className="lv-sp-pb-list"
          data-hidden-small={open ? '' : undefined}
        >
          <div className="lv-sp-replies-tools">
            <label className="lv-sp-search">
              <Search size={16} aria-hidden />
              <span className="lv-sp-sr">Search the playbook</span>
              <input
                value={q}
                maxLength={60}
                placeholder="Search: code, withdrawal, locked…"
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <select
              className="lv-sp-ha-topic"
              aria-label="Category"
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as SupportCategory | '')
              }
            >
              <option value="">Every category</option>
              {supportCategories.map((c) => (
                <option key={c} value={c}>
                  {supportCategoryLabels[c]}
                </option>
              ))}
            </select>
          </div>
          {found.length ? (
            <ul className="lv-sp-pb-guides">
              {found.map((g) => (
                <li key={g.id}>
                  <button
                    type="button"
                    aria-current={g.id === open?.id ? 'true' : undefined}
                    onClick={() => onOpen(g.id)}
                  >
                    <b>{g.title}</b>
                    <span>{supportCategoryLabels[g.category]}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="lv-sp-thread-state" role="status">
              No guide matches “{q}”. Try a shorter word, or pass the ticket to
              your team lead.
            </div>
          )}
        </div>
        {open ? (
          <article className="lv-sp-pb-guide" aria-labelledby="lv-sp-pb-title">
            <button
              type="button"
              className="lv-sp-pb-back"
              onClick={() => onOpen('')}
            >
              All guides
            </button>
            <p className="lv-sp-pb-cat">
              {supportCategoryLabels[open.category]}
            </p>
            <h2 id="lv-sp-pb-title">{open.title}</h2>
            <p className="lv-sp-pb-says">“{open.says}”</p>
            <h3>Check</h3>
            <ul>
              {open.check.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <h3>What to do</h3>
            <ol>
              {open.fix.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
            <h3>Pass it on</h3>
            <p>{open.passOn}</p>
            <div className="lv-sp-pb-never">
              <h3>Never</h3>
              <ul>
                {open.never.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          </article>
        ) : (
          <div className="lv-sp-pb-empty" data-hidden-small="">
            Choose a guide to see what to check and what to do.
          </div>
        )}
      </div>
    </section>
  );
}
