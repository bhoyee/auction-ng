'use client';
import { categoryIconComponent } from './category-icon-bank';

/**
 * One category icon for the header menu, in its own chunk (2026-11-29): the
 * icon bank downloads when someone opens the menu, not with every page. The
 * menu's links themselves stay in the page HTML.
 */
export default function CategoryMenuIcon({
  name,
  icon,
}: {
  name: string;
  icon?: string | null;
}) {
  const Icon = categoryIconComponent({ name, icon });
  return <Icon size={24} strokeWidth={1.75} />;
}
