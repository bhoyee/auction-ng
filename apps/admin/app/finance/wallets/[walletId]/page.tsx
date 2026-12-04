import { StaffWorkspace } from '../../../staff-workspace';
// One buyer's wallet renders the same staff workspace, which opens Finance ›
// wallet from the address (so links and reloads work).
export default function WalletPage() {
  return <StaffWorkspace />;
}
