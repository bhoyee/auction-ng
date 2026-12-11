import { StaffWorkspace } from '../../staff-workspace';
// Report routes (/reports, /reports/sales, …) render the same staff
// workspace, which opens Reports from the address.
export default function ReportsPage() {
  return <StaffWorkspace />;
}
