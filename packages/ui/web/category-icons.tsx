import type { MouseEvent } from 'react';
import { categoryIconComponent } from './category-icon-bank';

export {
  categoryIconBank,
  categoryIconComponent,
  categoryIconId,
} from './category-icon-bank';

/**
 * A compact category tile (2026-11-29): the icon on a tinted square with the
 * name beneath, used six to a row on desktop in the category menu and on
 * /categories. No "open lots" count: it showed 0 everywhere between sales.
 */
export function CategoryIconTile({
  href,
  name,
  icon,
  onClick,
}: {
  href: string;
  name: string;
  icon?: string | null;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const Icon = categoryIconComponent({ name, icon });
  return (
    <a className="agn-category-chip" href={href} onClick={onClick}>
      <span className="agn-category-chip-icon" aria-hidden="true">
        <Icon size={24} strokeWidth={1.75} />
      </span>
      <span className="agn-category-chip-name">{name}</span>
    </a>
  );
}
