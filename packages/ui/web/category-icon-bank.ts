import {
  Armchair,
  Baby,
  BedDouble,
  Bike,
  Blocks,
  BookOpen,
  BriefcaseBusiness,
  Camera,
  Car,
  Coffee,
  CookingPot,
  Drill,
  Dumbbell,
  Fan,
  Flower2,
  Footprints,
  Gamepad2,
  Gem,
  Gift,
  Hammer,
  Headphones,
  HeartPulse,
  Lamp,
  Laptop,
  Lightbulb,
  Luggage,
  Microwave,
  Monitor,
  Music,
  Package,
  Paintbrush,
  PawPrint,
  Plug,
  Printer,
  Refrigerator,
  Shirt,
  ShoppingBag,
  Smartphone,
  Sofa,
  Sparkles,
  Speaker,
  Tag,
  Tent,
  Tv,
  Utensils,
  Volleyball,
  WashingMachine,
  Watch,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { CategoryIconId } from '@auction-ng/shared/lot-setup';

/**
 * The category icon bank (2026-11-29), shared by the admin picker and the
 * buyer category menu and page. Ids match `categoryIcons` in shared.
 */
export const categoryIconBank: Record<
  CategoryIconId,
  { label: string; Icon: LucideIcon }
> = {
  smartphone: { label: 'Phones', Icon: Smartphone },
  laptop: { label: 'Laptops & computers', Icon: Laptop },
  'cooking-pot': { label: 'Cookware & kitchen', Icon: CookingPot },
  monitor: { label: 'Monitors & screens', Icon: Monitor },
  shirt: { label: 'Clothing', Icon: Shirt },
  sofa: { label: 'Furniture', Icon: Sofa },
  baby: { label: 'Baby & toddler', Icon: Baby },
  wrench: { label: 'Tools', Icon: Wrench },
  tag: { label: 'General', Icon: Tag },
  headphones: { label: 'Electronics & audio', Icon: Headphones },
  tv: { label: 'Televisions', Icon: Tv },
  camera: { label: 'Cameras', Icon: Camera },
  gamepad: { label: 'Gaming', Icon: Gamepad2 },
  watch: { label: 'Watches', Icon: Watch },
  speaker: { label: 'Speakers', Icon: Speaker },
  printer: { label: 'Printers & office tech', Icon: Printer },
  plug: { label: 'Power & accessories', Icon: Plug },
  lightbulb: { label: 'Lighting', Icon: Lightbulb },
  refrigerator: { label: 'Appliances', Icon: Refrigerator },
  'washing-machine': { label: 'Laundry', Icon: WashingMachine },
  microwave: { label: 'Small appliances', Icon: Microwave },
  coffee: { label: 'Coffee makers', Icon: Coffee },
  utensils: { label: 'Dining & tableware', Icon: Utensils },
  fan: { label: 'Fans & cooling', Icon: Fan },
  armchair: { label: 'Living room', Icon: Armchair },
  bed: { label: 'Bedroom', Icon: BedDouble },
  lamp: { label: 'Home decor', Icon: Lamp },
  footprints: { label: 'Shoes', Icon: Footprints },
  'shopping-bag': { label: 'Bags & fashion', Icon: ShoppingBag },
  gem: { label: 'Jewellery', Icon: Gem },
  sparkles: { label: 'Beauty', Icon: Sparkles },
  'heart-pulse': { label: 'Health', Icon: HeartPulse },
  blocks: { label: 'Toys & games', Icon: Blocks },
  dumbbell: { label: 'Fitness', Icon: Dumbbell },
  volleyball: { label: 'Sports', Icon: Volleyball },
  bike: { label: 'Bikes', Icon: Bike },
  tent: { label: 'Outdoors', Icon: Tent },
  car: { label: 'Car & auto', Icon: Car },
  drill: { label: 'Home improvement', Icon: Drill },
  hammer: { label: 'Hardware', Icon: Hammer },
  paintbrush: { label: 'Arts & crafts', Icon: Paintbrush },
  flower: { label: 'Garden', Icon: Flower2 },
  'paw-print': { label: 'Pet supplies', Icon: PawPrint },
  book: { label: 'Books', Icon: BookOpen },
  briefcase: { label: 'Office', Icon: BriefcaseBusiness },
  luggage: { label: 'Travel & luggage', Icon: Luggage },
  music: { label: 'Musical instruments', Icon: Music },
  gift: { label: 'Gifts', Icon: Gift },
  package: { label: 'Mixed lots', Icon: Package },
};

// Categories still on the default "tag" get an icon from their name, so
// existing categories look right before staff choose one. Order matters:
// the first match wins ("Kids' Clothing" → clothing, "Coffee Makers" → coffee).
const byName: [RegExp, CategoryIconId][] = [
  [/coffee/, 'coffee'],
  [/vacuum|clean/, 'fan'],
  [/cookware|kitchen|cook/, 'cooking-pot'],
  [/televis|\btv\b/, 'tv'],
  [/camera/, 'camera'],
  [/laptop|computer/, 'laptop'],
  [/phone|tablet|ipad/, 'smartphone'],
  [/toy/, 'blocks'],
  [/game|gaming|console/, 'gamepad'],
  [/baby|toddler|nursery/, 'baby'],
  [/cloth|fashion|wear|dress/, 'shirt'],
  [/shoe|footwear|sneaker/, 'footprints'],
  [/bag|handbag/, 'shopping-bag'],
  [/jewel/, 'gem'],
  [/watch/, 'watch'],
  [/beauty|cosmetic|skin|hair/, 'sparkles'],
  [/health|medical|wellness/, 'heart-pulse'],
  [/fitness|gym|exercise/, 'dumbbell'],
  [/sport/, 'volleyball'],
  [/bike|cycl/, 'bike'],
  [/outdoor|camping|tent/, 'tent'],
  [/garden|plant/, 'flower'],
  [/pet|dog|cat/, 'paw-print'],
  [/home improvement|diy|hardware/, 'drill'],
  [/tool/, 'wrench'],
  [/furniture|sofa/, 'sofa'],
  [/bed|mattress/, 'bed'],
  [/decor|lamp|light/, 'lamp'],
  [/appliance|fridge|refrigerator|freezer/, 'refrigerator'],
  [/laundry|washing/, 'washing-machine'],
  [/audio|speaker|sound/, 'speaker'],
  [/electronic/, 'headphones'],
  [/office|stationery/, 'briefcase'],
  [/book/, 'book'],
  [/car|auto|vehicle/, 'car'],
  [/travel|luggage/, 'luggage'],
  [/music|instrument/, 'music'],
  [/art|craft/, 'paintbrush'],
  [/gift/, 'gift'],
];

export function categoryIconId(category: {
  name: string;
  icon?: string | null;
}): CategoryIconId {
  const chosen = category.icon as CategoryIconId | undefined;
  if (chosen && chosen !== 'tag' && chosen in categoryIconBank) return chosen;
  const name = category.name.toLowerCase();
  return byName.find(([pattern]) => pattern.test(name))?.[1] ?? 'tag';
}

export function categoryIconComponent(category: {
  name: string;
  icon?: string | null;
}): LucideIcon {
  return categoryIconBank[categoryIconId(category)].Icon;
}
