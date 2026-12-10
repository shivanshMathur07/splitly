// Regression guard for "taps need 2-3 tries on mobile": every route reads the session
// cookie, so it's dynamic. Without a loading boundary Next can't prefetch it and a tap waits
// for the full server render with no visible change. The @modal parallel slot is rendered on
// every navigation, so it needs a boundary too or it blocks instant navigation everywhere.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const app = path.join(__dirname, "..", "src", "app");
const has = (rel: string) => fs.existsSync(path.join(app, rel, "loading.tsx"));

describe("instant navigation boundaries", () => {
  it.each(["", "groups", "groups/[id]", "friends", "friends/[id]", "activity", "insights", "spending", "spending/new", "spending/[id]", "expenses/[id]", "expenses/new", "profile"])(
    "route /%s has a loading.tsx",
    (r) => expect(has(r)).toBe(true),
  );
  it("the @modal slot (and its catch-all) has loading boundaries", () => {
    expect(has("@modal")).toBe(true);
    expect(has("@modal/[...catchAll]")).toBe(true);
    expect(has("@modal/(.)expenses/new")).toBe(true);
  });
});
