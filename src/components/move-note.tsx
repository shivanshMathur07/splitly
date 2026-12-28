export function MoveNote({ description }: { description: string }) {
  return (
    <p className="mb-4 rounded-xl bg-teal-50 px-3 py-2 text-sm text-teal-800" data-testid="move-note">
      Moving <b>{description}</b> from My spending. Pick the group or friends and how to split it. Once saved, it leaves My spending so it isn&apos;t counted twice.
    </p>
  );
}
