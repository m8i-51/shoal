import { describe, it, expect } from "vitest";
import type { Page } from "playwright";
import { fieldCandidates, fieldTargetHasTarget, fieldTargetHint } from "../field-target";

/** Records how each candidate was built, so the lookup order is observable. */
function recordingPage(): Page {
  const tag = (desc: string): Record<string, unknown> => {
    const loc: Record<string, unknown> = { desc };
    loc.first = () => tag(`${desc}.first`);
    loc.filter = () => tag(`${desc}.filter`);
    loc.locator = (sel: string) => tag(`${desc}>${sel}`);
    loc.getByRole = (role: string) => tag(`${desc}>role:${role}`);
    return loc;
  };
  return {
    locator: (sel: string) => tag(`css:${sel}`),
    getByPlaceholder: (t: string) => tag(`placeholder:${t}`),
    getByLabel: (t: string) => tag(`label:${t}`),
    getByRole: (role: string, opts: { name: string }) => tag(`role:${role}:${opts.name}`),
  } as unknown as Page;
}

const descs = (page: Page, target: Parameters<typeof fieldCandidates>[1], control: "text" | "select") =>
  fieldCandidates(page, target, control).map((l) => (l as unknown as { desc: string }).desc);

describe("fieldCandidates", () => {
  it("ref だけなら aria-ref の1件だけを試す", () => {
    expect(descs(recordingPage(), { ref: " e12 " }, "text")).toEqual(["css:aria-ref=e12"]);
  });

  it("text はラベル系のあと、最後に同名グループの textbox を試す", () => {
    const d = descs(recordingPage(), { label: "Notes", ref: "e9" }, "text");
    expect(d[0]).toBe("css:aria-ref=e9");
    expect(d.slice(2, 4)).toEqual(["placeholder:Notes", "label:Notes"]);
    expect(d.at(-1)).toBe("role:group:Notes>role:textbox.first");
  });

  it("select は aria-label を先に、最後に同名グループの combobox を試す", () => {
    const d = descs(recordingPage(), { label: "Status" }, "select");
    expect(d[0]).toBe("label:Status");
    expect(d.at(-1)).toBe("role:group:Status>role:combobox.first");
  });

  it("ラベルも ref もなければ候補なし", () => {
    expect(descs(recordingPage(), { label: "  " }, "text")).toEqual([]);
  });
});

describe("fieldTargetHint / fieldTargetHasTarget", () => {
  it("ラベル優先、なければ ref", () => {
    expect(fieldTargetHint({ label: "Email", ref: "e1" })).toBe("Email");
    expect(fieldTargetHint({ ref: "e1" })).toBe("ref=e1");
    expect(fieldTargetHasTarget({})).toBe(false);
    expect(fieldTargetHasTarget({ ref: "e1" })).toBe(true);
  });
});
