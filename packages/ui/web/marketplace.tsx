'use client';
import { BrandLogo } from './brand-logo';
import { productImageSource } from './demo-image';
import { useState, type ReactNode } from 'react';
import {
  Smartphone,
  Headphones,
  Laptop,
  CookingPot,
  Armchair,
  Shirt,
  Sparkles,
  Drill,
  Blocks,
  Dumbbell,
  BriefcaseBusiness,
  Grid2X2,
  ChevronDown,
  Tags,
  BadgePercent,
  Clock3,
  Trophy,
  CircleHelp,
  BookOpen,
  Mail,
  RotateCcw,
  MessageCircle,
} from 'lucide-react';

export const categoryIcons = [
  Headphones,
  Smartphone,
  Laptop,
  CookingPot,
  CookingPot,
  Armchair,
  Shirt,
  Sparkles,
  Drill,
  Blocks,
  Dumbbell,
  BriefcaseBusiness,
];
function categoryIcon(name: string) {
  const lower = name.toLowerCase();
  const index = [
    'electronics',
    'phone',
    'computer',
    'appliance',
    'kitchen',
    'furniture',
    'fashion',
    'beauty',
    'tool',
    'children',
    'sport',
    'office',
  ].findIndex((part) => lower.includes(part));
  return categoryIcons[index] ?? Grid2X2;
}
export type MarketplaceCategory = {
  id: string;
  name: string;
  image?: string;
  count?: number;
};
const shoppingLinks = [
  { href: '/deals', label: 'All Deals', Icon: Tags },
  { href: '/top-deals', label: 'Top Deals', Icon: BadgePercent },
  { href: '/ending-soon', label: 'Ending Soon', Icon: Clock3 },
  { href: '/instant-win', label: 'Instant Win', Icon: Trophy },
  { href: '/upcoming-deals', label: 'Upcoming Deals', Icon: Clock3 },
] as const;
export function CategoryStrip({
  categories,
  currentPath,
}: {
  categories: MarketplaceCategory[];
  /** Highlights the deals link for the page being viewed. */
  currentPath?: string;
}) {
  return (
    <nav className="agn-category-strip" aria-label="Shop deals">
      <div className="agn-container">
        <CategoryMenu categories={categories} />
        <div className="agn-shopping-links">
          {shoppingLinks.map(({ href, label, Icon }) => (
            <a
              key={href}
              href={href}
              aria-current={currentPath === href ? 'page' : undefined}
            >
              <Icon size={18} aria-hidden="true" />
              {label}
            </a>
          ))}
        </div>
      </div>
    </nav>
  );
}
export function CategoryMenu({
  categories,
}: {
  categories: MarketplaceCategory[];
}) {
  // Category pictures load only once the menu is opened (2026-11-29); in the
  // closed menu they were fetched before the home hero painted.
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="agn-menu agn-category-menu"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary>
        <Grid2X2 size={19} aria-hidden="true" />
        All categories
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="agn-mega-menu">
        <a href="/categories">
          <Grid2X2 size={18} aria-hidden="true" />
          <span>Browse all categories</span>
        </a>
        {categories.map((category) => {
          const Icon = categoryIcon(category.name);
          return (
            <a
              key={category.id}
              href={`/categories/${category.id}`}
              onClick={(event) => {
                const details = event.currentTarget.closest('details');
                if (details) details.open = false;
              }}
            >
              {opened && category.image && (
                <img
                  src={productImageSource(category.image)}
                  alt=""
                  width={64}
                  height={48}
                  loading="lazy"
                />
              )}
              <Icon size={18} aria-hidden="true" />
              <span>
                {category.name}
                {category.count !== undefined && (
                  <small>{category.count} open lots</small>
                )}
              </span>
            </a>
          );
        })}
      </div>
    </details>
  );
}
export function MarketplaceHeader({
  search,
  actions,
  whatsappHref,
  signedIn = false,
}: {
  search: ReactNode;
  actions: ReactNode;
  whatsappHref?: string;
  signedIn?: boolean;
}) {
  return (
    <header
      className={`agn-market-header${signedIn ? ' agn-market-header--signed-in' : ''}`}
    >
      <div className="agn-container agn-market-header-inner">
        <a href="/" className="agn-wordmark" aria-label="GiddyDeal home">
          <BrandLogo />
          {/* Square mark for the compact phone header; lazy + hidden until then. */}
          <img
            className="agn-wordmark-mark"
            src="/img/gd-mark-96.webp"
            alt=""
            width={36}
            height={36}
            loading="lazy"
            decoding="async"
          />
        </a>
        {search}
        <div className="agn-header-support">
          <details className="agn-menu agn-help-menu">
            <summary aria-label="Help">
              <CircleHelp size={20} aria-hidden="true" />
              <span>Help</span>
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="agn-account-menu agn-help-links">
              <a href="/help">
                <BookOpen size={19} aria-hidden="true" />
                Help centre
              </a>
              <a href="/contact">
                <Mail size={19} aria-hidden="true" />
                Contact us
              </a>
              <a href="/help#returns">
                <RotateCcw size={19} aria-hidden="true" />
                Returns &amp; refunds
              </a>
              {whatsappHref ? (
                <a
                  className="agn-whatsapp"
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Chat on WhatsApp"
                >
                  <MessageCircle size={20} aria-hidden="true" />
                  <span>WhatsApp</span>
                </a>
              ) : (
                <button
                  className="agn-whatsapp"
                  type="button"
                  disabled
                  aria-label="WhatsApp support not configured"
                  title="WhatsApp support is not configured yet"
                >
                  <MessageCircle size={20} aria-hidden="true" />
                  <span>WhatsApp</span>
                </button>
              )}
            </div>
          </details>
        </div>
        <div className="agn-header-actions">{actions}</div>
      </div>
    </header>
  );
}
