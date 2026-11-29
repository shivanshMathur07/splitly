// Route loading skeletons. They are what a tap shows *immediately* (Next prefetches them),
// while the server renders the real page.

function Bar({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-slate-200/80 ${className}`} />;
}

function CardRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="card space-y-4">
      <Bar className="h-4 w-32" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Bar className="h-10 w-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Bar className="h-3.5 w-2/3" />
            <Bar className="h-3 w-1/3" />
          </div>
          <Bar className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

/** Generic page: title, summary tiles, a list. */
export function PageSkeleton({ tiles = 0, rows = 5 }: { tiles?: number; rows?: number }) {
  return (
    <div className="space-y-4 md:space-y-6" data-testid="route-skeleton" aria-busy="true" aria-label="Loading">
      <Bar className="h-7 w-44" />
      {tiles > 0 && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {Array.from({ length: tiles }, (_, i) => (
            <div key={i} className="card space-y-2">
              <Bar className="h-3 w-16" />
              <Bar className="h-6 w-24" />
            </div>
          ))}
        </div>
      )}
      <CardRows rows={rows} />
    </div>
  );
}

/** Group / friend page: header with icon, two buttons, settle-up card, list. */
export function DetailSkeleton() {
  return (
    <div className="space-y-4 md:space-y-6" data-testid="route-skeleton" aria-busy="true" aria-label="Loading">
      <div className="flex items-center gap-3">
        <Bar className="h-12 w-12 rounded-2xl" />
        <div className="flex-1 space-y-2">
          <Bar className="h-6 w-40" />
          <Bar className="h-3.5 w-28" />
        </div>
      </div>
      <div className="flex gap-2">
        <Bar className="h-11 flex-1 rounded-xl" />
        <Bar className="h-11 flex-1 rounded-xl" />
      </div>
      <CardRows rows={3} />
      <CardRows rows={4} />
    </div>
  );
}

/** Expense detail. */
export function ExpenseSkeleton() {
  return (
    <div className="mx-auto max-w-2xl space-y-4" data-testid="route-skeleton" aria-busy="true" aria-label="Loading">
      <Bar className="h-4 w-24" />
      <div className="card space-y-3">
        <div className="flex gap-3">
          <Bar className="h-12 w-12 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <Bar className="h-6 w-1/2" />
            <Bar className="h-7 w-28" />
            <Bar className="h-3.5 w-2/3" />
          </div>
        </div>
      </div>
      <CardRows rows={3} />
    </div>
  );
}

/** Expense form (full page or inside the sheet). */
export function FormSkeleton() {
  return (
    <div className="space-y-4" data-testid="form-skeleton" aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-1.5">
          <Bar className="h-3 w-20" />
          <Bar className="h-11 w-full rounded-xl" />
        </div>
      ))}
      <Bar className="h-24 w-full rounded-xl" />
      <Bar className="h-11 w-full rounded-xl" />
    </div>
  );
}
