import { z } from 'zod';
import { databaseValues } from './database-values';

// Condition badge colours staff can pick in Lot setup. The same names drive
// the badges on the buyer website, the mobile app and admin
// (palette in packages/ui tokens.conditionPalette).
export const conditionColours = [
  'green',
  'mint',
  'indigo',
  'blue',
  'amber',
  'red',
  'grey',
] as const;
export type ConditionColour = (typeof conditionColours)[number];
export type ConditionKey = (typeof databaseValues.lotConditions)[number];

// Used until the live settings load, and if they can't be loaded.
export const conditionDefaults: Record<
  ConditionKey,
  { label: string; colour: ConditionColour }
> = {
  new: { label: 'New', colour: 'green' },
  like_new: { label: 'Like new', colour: 'mint' },
  open_box: { label: 'Open box', colour: 'indigo' },
  damaged: { label: 'Damaged', colour: 'red' },
  untested: { label: 'Untested', colour: 'amber' },
};

// What each grade means for buyers (2026-12-01), used when the meanings
// staff keep in Lot setup could not be loaded.
export const conditionMeaningDefaults: Record<ConditionKey, string> = {
  new: 'Unused, in the original sealed packaging.',
  like_new: 'Opened but unused or barely used, with no visible wear.',
  open_box:
    'Box opened or damaged; the item works and may be missing small extras.',
  damaged: 'Visible damage or a known fault, described in the listing.',
  untested:
    'Not checked by staff. Sold as seen, with no promise that it works.',
};

export const publicConditionSchema = z
  .object({
    key: z.enum(databaseValues.lotConditions),
    label: z.string(),
    meaning: z.string(),
    colour: z.enum(conditionColours),
    active: z.boolean(),
  })
  .strict();
export const publicConditionListSchema = z
  .object({ items: z.array(publicConditionSchema).max(20) })
  .strict();
export type PublicCondition = z.infer<typeof publicConditionSchema>;
