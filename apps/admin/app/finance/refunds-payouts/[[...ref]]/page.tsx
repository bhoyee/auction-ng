import { StaffWorkspace } from '../../../staff-workspace';
// Finance › Refunds and payouts renders the same staff workspace, which
// opens the queue (and a REF-/PAY- item) from the address.
export default function RefundsPayoutsPage() {
  return <StaffWorkspace />;
}
