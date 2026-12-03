import { formatNaira } from '@auction-ng/shared/money';

/**
 * The Product information cards on the item page, in the website's order
 * (2026-11-29). Pure, so it is unit tested without React Native. Staff-only
 * codes (such as the supplier label) are never part of the public lot.
 */
export type ProductInformationRow =
  | { name: 'Condition'; kind: 'condition' }
  | { name: string; kind: 'text'; value: string; tabular?: boolean };

export function productInformationRows(lot: {
  lotNumber: string;
  category: { name: string };
  brand?: string | null;
  details: { name: string; value: string }[];
  retailPriceKobo: number;
  location: { name: string };
}): ProductInformationRow[] {
  return [
    { name: 'Condition', kind: 'condition' },
    { name: 'Lot number', kind: 'text', value: lot.lotNumber, tabular: true },
    { name: 'Category', kind: 'text', value: lot.category.name },
    ...(lot.brand
      ? [{ name: 'Brand', kind: 'text' as const, value: lot.brand }]
      : []),
    ...lot.details.map((d) => ({
      name: d.name,
      kind: 'text' as const,
      value: d.value,
    })),
    {
      name: 'Retail estimate',
      kind: 'text',
      value: formatNaira(lot.retailPriceKobo),
      tabular: true,
    },
    { name: 'Pickup centre', kind: 'text', value: lot.location.name },
  ];
}
