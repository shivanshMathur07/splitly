import { RouteSheet } from "@/components/bottom-sheet";
import { FormSkeleton } from "@/components/skeletons";

/** The FAB opens the sheet instantly; the form streams in when the server has it. */
export default function Loading() {
  return (
    <RouteSheet title="Add an expense" testId="sheet-add-expense-loading">
      <FormSkeleton />
    </RouteSheet>
  );
}
