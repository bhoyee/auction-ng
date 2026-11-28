/**
 * The supplier's sticker code on an item (owner request 2026-11-28), shown
 * to staff in red next to the lot number so the warehouse can find it.
 * Staff screens only; never rendered on buyer pages.
 */
export function SupplierLabelTag({
  label,
  compact = false,
}: {
  label: string | null | undefined;
  /** Just the code, for tight rows; the full name stays in the tooltip. */
  compact?: boolean;
}) {
  if (!label) return null;
  return (
    <span
      className="lv-supplier-label"
      title={`Supplier label ${label}`}
      aria-label={`Supplier label ${label}`}
    >
      {compact ? label : `Supplier label: ${label}`}
    </span>
  );
}
