import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react-native';
import * as Haptics from 'expo-haptics';
import { mobileTheme as t } from '@auction-ng/ui';
import { Body, Button } from './controls';
import { Loading, Notice } from './page';
import { colors } from './styles';
import { categoryIcon } from '../../lib/category-icons';
import { categoryGroups, type CategoryGroup } from '../../lib/category-groups';
import type { BrowseCollection } from '../../lib/browse-collections';

type Category = {
  id: string;
  name: string;
  parentId: string | null;
  icon?: string;
  activeLotCount?: number;
};

/** Shortcut pills above the category list, in sentence case. */
const shortcuts: { value: BrowseCollection; label: string }[] = [
  { value: 'All Deals', label: 'All deals' },
  { value: 'Ending Soon', label: 'Ending soon' },
  { value: 'Instant Win', label: 'Instant Win' },
  { value: 'Top Deals', label: 'Top deals' },
  { value: 'Upcoming', label: 'Upcoming' },
];

const tap = () => void Haptics.selectionAsync().catch(() => undefined);

/**
 * Browse landing (owner request 2026-12-13, modelled on Amazon's Browse tab):
 * shortcut pills, then every category as a row with its icon. A category
 * with sub-categories expands in place; the others open their deals.
 */
export function BrowseLanding({
  categories,
  error,
  loading,
  onRetry,
  onShortcut,
  onCategory,
}: {
  categories: readonly Category[];
  error: string;
  loading: boolean;
  onRetry: () => void;
  onShortcut: (value: BrowseCollection) => void;
  onCategory: (category: Category) => void;
}) {
  const groups = categoryGroups(categories);
  return (
    <ScrollView contentContainerStyle={b.page}>
      <Body tone="section" style={b.heading}>
        Your shortcuts
      </Body>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={b.pills}
      >
        {shortcuts.map((item) => (
          <Pressable
            key={item.value}
            accessibilityRole="button"
            style={({ pressed }) => [b.pill, pressed && b.pressed]}
            onPress={() => {
              tap();
              onShortcut(item.value);
            }}
          >
            <Body style={b.pillText}>{item.label}</Body>
          </Pressable>
        ))}
      </ScrollView>
      <Body tone="section" style={b.heading}>
        Browse by category
      </Body>
      <Notice message={error} onClose={onRetry} />
      {loading && <Loading />}
      {!loading && !error && groups.length === 0 && (
        <View style={b.empty}>
          <Body>No categories yet. New deals are added every day.</Body>
          <Button variant="secondary" onPress={() => onShortcut('All Deals')}>
            See all deals
          </Button>
        </View>
      )}
      <View style={b.list}>
        {groups.map((group) => (
          <CategoryRow
            key={group.category.id}
            group={group}
            onCategory={onCategory}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function CategoryRow({
  group,
  onCategory,
}: {
  group: CategoryGroup<Category>;
  onCategory: (category: Category) => void;
}) {
  const [open, setOpen] = useState(false);
  const { category, children, liveDeals } = group;
  const Icon = categoryIcon(category);
  const expandable = children.length > 0;
  const Chevron = !expandable ? ChevronRight : open ? ChevronUp : ChevronDown;
  return (
    <View style={b.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={expandable ? { expanded: open } : undefined}
        accessibilityLabel={`${category.name}${liveDeals ? `, ${liveDeals} live deals` : ''}`}
        style={({ pressed }) => [b.rowHead, pressed && b.pressed]}
        onPress={() => {
          tap();
          if (expandable) setOpen((value) => !value);
          else onCategory(category);
        }}
      >
        <View style={b.tile}>
          <Icon size={26} color={colors['indigo-900']} accessible={false} />
        </View>
        <View style={b.rowText}>
          <Body style={b.rowName} numberOfLines={2}>
            {category.name}
          </Body>
          {liveDeals > 0 && (
            <Body tone="fine" style={b.count}>
              {liveDeals === 1 ? '1 live deal' : `${liveDeals} live deals`}
            </Body>
          )}
        </View>
        <Chevron size={22} color={colors.ink} accessible={false} />
      </Pressable>
      {expandable && open && (
        <View style={b.children}>
          {[category, ...children].map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              style={({ pressed }) => [b.child, pressed && b.pressed]}
              onPress={() => {
                tap();
                onCategory(item);
              }}
            >
              <Body style={item === category ? b.childAll : undefined}>
                {item === category ? `All ${category.name}` : item.name}
              </Body>
              <ChevronRight
                size={18}
                color={colors['slate-600']}
                accessible={false}
              />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const b = StyleSheet.create({
  page: { padding: t.spacing.lg, gap: t.spacing.md, paddingBottom: 48 },
  heading: { fontWeight: '800', color: colors.ink },
  pills: { gap: t.spacing.sm, paddingBottom: t.spacing.sm },
  pill: {
    minHeight: t.layout.touch,
    justifyContent: 'center',
    paddingHorizontal: t.spacing.lg,
    borderWidth: 1,
    borderColor: colors['slate-600'],
    borderRadius: t.layout.touch / 2,
    backgroundColor: colors.surface,
  },
  pillText: { color: colors.ink, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  list: { gap: t.spacing.md },
  row: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: t.radius.card,
    overflow: 'hidden',
  },
  rowHead: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.md,
    paddingRight: t.spacing.lg,
  },
  tile: {
    width: 72,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors['indigo-50'],
  },
  rowText: { flex: 1, gap: 2, paddingVertical: t.spacing.md },
  rowName: { color: colors.ink, fontWeight: '600' },
  count: { color: colors['slate-600'] },
  children: {
    borderTopWidth: 1,
    borderColor: colors.line,
    paddingLeft: 72 + t.spacing.md,
    paddingRight: t.spacing.lg,
  },
  child: {
    minHeight: t.layout.touch,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  childAll: { fontWeight: '700', color: colors['indigo-900'] },
  empty: { gap: t.spacing.md },
});
