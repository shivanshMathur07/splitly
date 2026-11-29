import { FormSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <div className="mx-auto max-w-xl card">
      <FormSkeleton />
    </div>
  );
}
