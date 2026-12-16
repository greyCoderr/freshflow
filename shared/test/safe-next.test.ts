import { describe, expect, it } from "vitest";
import { safeNextPath } from "../src/access.js";

describe("safeNextPath (post-login redirect)", () => {
  it("keeps same-site paths", () => {
    for (const p of ["/", "/orders/FF-1", "/staff/members?id=3", "/checkout#x"]) expect(safeNextPath(p)).toBe(p);
  });
  it("refuses anything that could leave the site", () => {
    for (const p of ["https://evil.example", "//evil.example", "/\\evil.example", "/\\/evil.example", "/\tevil", "/\n/evil", "evil", "", null, undefined, "/login?next=/x"]) {
      expect(safeNextPath(p as string)).toBeNull();
    }
  });
});
