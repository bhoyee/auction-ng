'use client';

import type { StaffHubOptions } from '@auction-ng/shared';

/**
 * Hub chips for the invite form and the staff member page (staff and roles
 * part 4, 2026-12-12). Nothing ticked means every hub, which only staff who
 * work across all hubs may give.
 */
export function StaffHubPicker({
  options,
  value,
  onChange,
  disabled = false,
}: {
  options: StaffHubOptions | undefined;
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const toggle = (id: string) =>
    onChange(
      value.includes(id) ? value.filter((v) => v !== id) : [...value, id],
    );
  return (
    <fieldset className="lv-staff-hubs" disabled={disabled}>
      <legend>Hubs</legend>
      <p className="lv-staff-hubs-hint">
        {options?.canGiveAllHubs === false
          ? 'Pick at least one hub. They’ll only see lots, batches, bins and pickups there.'
          : 'They’ll only see lots, batches, bins and pickups at the hubs you pick. Leave all unticked for every hub.'}
      </p>
      {!options ? (
        <p role="status" className="lv-staff-hubs-hint">
          Loading hubs…
        </p>
      ) : options.items.length === 0 ? (
        <p className="lv-staff-hubs-hint">
          No pickup centres yet. Add one in Lot setup first.
        </p>
      ) : (
        <div className="lv-staff-hub-chips">
          {options.items.map((h) => (
            <label key={h.id} className="lv-staff-hub-chip">
              <input
                type="checkbox"
                checked={value.includes(h.id)}
                onChange={() => toggle(h.id)}
              />
              <span>
                {h.name}
                {h.closed && <small> · closed</small>}
              </span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
