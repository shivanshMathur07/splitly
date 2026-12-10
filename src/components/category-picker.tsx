"use client";

import { useState } from "react";
import type { CategoryRow } from "@/lib/services";

/**
 * Two-step category picker (category, then sub-category). With ~170 categories a single
 * dropdown is a long scroll on a phone; this keeps each list short. Value = the sub-category id,
 * or the category id when no sub-category is picked.
 */
export function CategoryPicker({
  categories,
  value,
  onChange,
}: {
  categories: CategoryRow[];
  value: number | null;
  onChange: (id: number) => void;
}) {
  const parents = categories.filter((c) => !c.parent_id && c.id !== 1);
  const current = categories.find((c) => c.id === value);
  const parentId = current ? (current.parent_id ?? current.id) : 1;
  const [parent, setParent] = useState<number>(parentId);
  const subs = categories.filter((c) => c.parent_id === parent);
  const sub = current && current.parent_id === parent ? current.id : "";

  return (
    <div className="grid gap-2 sm:grid-cols-2 sm:gap-3" data-testid="category-picker">
      <div>
        <label className="label" htmlFor="category">Category</label>
        <select
          id="category"
          className="input"
          value={parent}
          onChange={(e) => {
            const p = Number(e.target.value);
            setParent(p);
            onChange(p);
          }}
        >
          <option value={1}>🧮 General</option>
          {parents.map((p) => <option key={p.id} value={p.id}>{p.icon} {p.name}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="subcategory">Sub-category</label>
        <select
          id="subcategory"
          className="input"
          value={sub}
          disabled={parent === 1 || subs.length === 0}
          onChange={(e) => onChange(e.target.value ? Number(e.target.value) : parent)}
        >
          <option value="">Any</option>
          {subs.map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
        </select>
      </div>
    </div>
  );
}
