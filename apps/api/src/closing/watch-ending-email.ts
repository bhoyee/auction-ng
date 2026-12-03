import { lotPath } from '@auction-ng/shared';
import { emailImageUrl, firstName } from './result-mail-extras';
import { siteUrl } from '../saved-searches/saved-search-email';
import template from './watch-ending-email.generated.json';

export type WatchEndingItem = {
  id: string;
  title: string;
  lotNumber: string;
  endAt: Date;
  images: { url: string }[];
};

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] ?? c,
  );
// One pass: inserted text (a title such as "{{x}}", or already-escaped rows
// in {{{items}}}) is never filled a second time.
function fill(
  source: string,
  values: Record<string, string>,
  html: boolean,
  raw: Record<string, string> = {},
) {
  return source.replace(
    /\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g,
    (_m, block: string | undefined, key: string | undefined) => {
      if (block) return raw[block] ?? '';
      const value = values[key ?? ''] ?? '';
      return html ? escape(value) : value;
    },
  );
}
const closes = (date: Date) =>
  date.toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }) + ' WAT';

/** The combined ending-soon email; null when nothing is left to send. */
export function watchEndingEmail(
  items: WatchEndingItem[],
  name?: string | null,
) {
  const first = items[0];
  if (!first) return null;
  const hi = firstName(name);
  const count = items.length;
  const heading =
    count === 1
      ? 'An item you watched ends soon'
      : `${count} items you watched end soon`;
  const intro = `${hi ? `Hi ${hi}, ` : ''}${count === 1 ? 'this item ends' : 'these items end'} in about an hour and you haven’t bid yet. Bid now if you still want ${count === 1 ? 'it' : 'them'}.`;
  const rows = (html: boolean) =>
    items
      .map((item) => {
        const imageUrl = emailImageUrl(item.images[0]?.url);
        const row = fill(
          html ? template.item : template.itemText,
          {
            title: item.title,
            closes: closes(item.endAt),
            itemUrl: siteUrl(lotPath(item), item.id),
            imageUrl: imageUrl ?? '',
          },
          html,
        );
        return html && !imageUrl
          ? row.replace(/<!--item-image-->[\s\S]*?<!--\/item-image-->/g, '')
          : row;
      })
      .join('');
  const values = {
    heading,
    intro,
    manageUrl: siteUrl('/watchlist', first.id),
  };
  return {
    Subject: `Ending soon: ${count === 1 ? 'an item' : `${count} items`} you watched — GiddyDeal`,
    Text: fill(template.text, values, false, { items: rows(false) }),
    HTML: fill(template.html, values, true, { items: rows(true) }),
  };
}
