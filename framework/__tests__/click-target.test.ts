import { describe, it, expect, vi } from "vitest";
import type { Page } from "playwright";
import {
  clickNameCandidates,
  extractAriaRef,
  bestSnapshotMatches,
  resolveClickLocator,
  resolveClickTarget,
  parseSnapshotClickables,
  clickDescribedElement,
  clickToolHasTarget,
} from "../click-target";

/** Redmine's roadmap: the sidebar anchor and the heading link share the name "Sprint 13". */
const ROADMAP_SNAPSHOT = [
  "- generic [ref=e1]:",
  "  - navigation [ref=e3]:",
  '    - link "Projects" [ref=e5]:',
  "      - /url: /projects",
  "  - generic [ref=e8]:",
  '    - link "Sprint 13" [ref=e92] [cursor=pointer]:',
  '      - /url: "#version-2"',
  "    - generic [ref=e100]:",
  '      - heading "Sprint 13" [level=3] [ref=e163]:',
  '        - link "Sprint 13" [ref=e164] [cursor=pointer]:',
  "          - /url: /versions/2",
  '      - link "Say \\"hi\\"" [ref=e170]:',
  "        - /url: /hi",
].join("\n");

describe("clickNameCandidates", () => {
  it("長い説明から accessible name になりそうな短い候補を先に出す", () => {
    const names = clickNameCandidates("Close button (×) on the tutorial overlay");
    expect(names[0]).toBe("Close");
    expect(names).toContain("Close button");
    expect(names).toContain("Close button (×) on the tutorial overlay");
  });

  it("引用符で囲まれた名前を候補にする", () => {
    expect(clickNameCandidates('Click the "Save draft" button')).toContain("Save draft");
  });

  it("空文字は空配列", () => {
    expect(clickNameCandidates("")).toEqual([]);
    expect(clickNameCandidates("   ")).toEqual([]);
  });
});

describe("extractAriaRef", () => {
  it("スナップショット記法の ref を取り出す", () => {
    expect(extractAriaRef('button "Close" [ref=e12]')).toBe("e12");
    expect(extractAriaRef("ref=e3")).toBe("e3");
    expect(extractAriaRef("e12")).toBe("e12");
  });

  it("説明文だけなら ref ではない", () => {
    expect(extractAriaRef("Close button (×) on the tutorial overlay")).toBeUndefined();
    expect(extractAriaRef("Next")).toBeUndefined();
  });
});

describe("bestSnapshotMatches", () => {
  const snapshot = `
- heading "Tutorial" [ref=e1]
- generic [ref=e10]:
  - button "Close" [ref=e2]
  - button "Next" [ref=e3]
`;

  it("説明文に含まれる短い accessible name の ref を返す", () => {
    expect(bestSnapshotMatches(snapshot, "Close button (×) on the tutorial overlay").map((n) => n.ref)).toEqual(["e2"]);
  });

  it("一致が無ければ空", () => {
    expect(bestSnapshotMatches(snapshot, "Download invoice")).toEqual([]);
  });

  it("同点の候補はすべて返す", () => {
    expect(bestSnapshotMatches(ROADMAP_SNAPSHOT, "Sprint 13 title link").map((n) => n.ref)).toEqual(["e92", "e164"]);
  });
});

function emptyLocator() {
  const loc = {
    first: vi.fn(() => loc),
    count: vi.fn().mockResolvedValue(0),
    click: vi.fn().mockRejectedValue(new Error("not found")),
    innerText: vi.fn().mockRejectedValue(new Error("not found")),
    getAttribute: vi.fn().mockResolvedValue(null),
  };
  return loc;
}

function presentLocator() {
  const loc = {
    first: vi.fn(() => loc),
    count: vi.fn().mockResolvedValue(1),
    click: vi.fn().mockResolvedValue(undefined),
    innerText: vi.fn().mockResolvedValue("Close"),
    getAttribute: vi.fn().mockResolvedValue("Close"),
  };
  return loc;
}

describe("resolveClickLocator", () => {
  it("説明文全体ではなく名前の部分一致でボタンを見つける", async () => {
    const closeBtn = presentLocator();
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn((_role: string, opts?: { name?: string | RegExp }) => {
        if (opts?.name === "Close") return closeBtn;
        return empty;
      }),
      getByText: vi.fn(() => empty),
      locator: vi.fn(() => empty),
      ariaSnapshot: vi.fn().mockResolvedValue("- button \"Close\" [ref=e2]"),
    } as unknown as Page;

    const loc = await resolveClickLocator(page, {
      description: "Close button (×) on the tutorial overlay",
    });
    expect(loc).toBe(closeBtn);
    expect(page.getByRole).toHaveBeenCalledWith("button", { name: "Close" });
  });

  it("ref だけでも対象を取る", async () => {
    const byRef = presentLocator();
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn(() => empty),
      getByText: vi.fn(() => empty),
      locator: vi.fn((sel: string) => (sel === "aria-ref=e12" ? byRef : empty)),
      ariaSnapshot: vi.fn(),
    } as unknown as Page;

    const loc = await resolveClickLocator(page, { ref: "e12" });
    expect(loc).toBe(byRef);
  });

  it("明示的な aria-ref でクリック対象を取る", async () => {
    const byRef = presentLocator();
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn(() => empty),
      getByText: vi.fn(() => empty),
      locator: vi.fn((sel: string) => (sel === "aria-ref=e2" ? byRef : empty)),
      ariaSnapshot: vi.fn(),
    } as unknown as Page;

    const loc = await resolveClickLocator(page, { description: "Close", ref: "e2" });
    expect(loc).toBe(byRef);
    expect(page.locator).toHaveBeenCalledWith("aria-ref=e2");
  });

  it("getByRole が外れたらスナップショットの ref にフォールバックする", async () => {
    const byRef = presentLocator();
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn(() => empty),
      getByText: vi.fn(() => empty),
      locator: vi.fn((sel: string) => (sel === "aria-ref=e2" ? byRef : empty)),
      ariaSnapshot: vi.fn().mockResolvedValue('- button "Close" [ref=e2]'),
    } as unknown as Page;

    const loc = await resolveClickLocator(page, {
      description: "Close button (×) on the tutorial overlay",
    });
    expect(loc).toBe(byRef);
    expect(page.ariaSnapshot).toHaveBeenCalled();
  });
});


describe("parseSnapshotClickables", () => {
  it("ref・名前・url・祖先のランドマークを読む", () => {
    const nodes = parseSnapshotClickables(ROADMAP_SNAPSHOT);
    expect(nodes.map((n) => [n.ref, n.name, n.url, n.landmarks])).toEqual([
      ["e5", "Projects", "/projects", ["navigation"]],
      ["e92", "Sprint 13", "#version-2", []],
      ["e164", "Sprint 13", "/versions/2", []],
      ["e170", 'Say "hi"', "/hi", []],
    ]);
  });
});

/** A page whose getByRole counts come from a table, and whose aria-ref locators all resolve. */
function namedPage(counts: Record<string, number>, snapshot: string) {
  const byRef = new Map<string, ReturnType<typeof presentLocator>>();
  const page = {
    getByRole: vi.fn((role: string, opts: { name: string; exact?: boolean }) => {
      const n = counts[`${role}:${opts.name}${opts.exact ? ":exact" : ""}`] ?? 0;
      const loc = n > 0 ? presentLocator() : emptyLocator();
      loc.count.mockResolvedValue(n);
      return loc;
    }),
    getByText: vi.fn(() => emptyLocator()),
    locator: vi.fn((sel: string) => {
      const loc = byRef.get(sel) ?? presentLocator();
      byRef.set(sel, loc);
      return loc;
    }),
    ariaSnapshot: vi.fn().mockResolvedValue(snapshot),
  };
  return { page: page as unknown as Page, byRef };
}

describe("resolveClickTarget with several elements of one name", () => {
  it("行き先の違う同名リンクは押さずに候補を返す", async () => {
    const { page } = namedPage({ "link:Sprint 13": 2, "link:Sprint 13:exact": 2 }, ROADMAP_SNAPSHOT);
    const target = await resolveClickTarget(page, { description: "Sprint 13" });
    expect(target.kind).toBe("ambiguous");
    if (target.kind !== "ambiguous") return;
    expect(target.candidates.map((c) => [c.ref, c.url])).toEqual([["e92", "#version-2"], ["e164", "/versions/2"]]);
  });

  it("行き先が同じなら1つとみなして押す", async () => {
    const snapshot = ['- link "Edit" [ref=e2]:', "  - /url: /issues/8/edit", '- link "Edit" [ref=e9]:', "  - /url: /issues/8/edit"].join("\n");
    const { page } = namedPage({ "link:Edit": 2, "link:Edit:exact": 2 }, snapshot);
    const target = await resolveClickTarget(page, { description: "Edit" });
    expect(target.kind).toBe("found");
    expect(page.locator).toHaveBeenCalledWith("aria-ref=e2");
  });

  it("部分一致が複数でも完全一致が1つならそれを押す", async () => {
    const { page } = namedPage({ "link:Watch": 3, "link:Watch:exact": 1 }, "");
    const target = await resolveClickTarget(page, { description: "Watch" });
    expect(target.kind).toBe("found");
    expect(page.ariaSnapshot).not.toHaveBeenCalled();
  });

  it("ナビゲーションの中と外に分かれるなら外を押す", async () => {
    const snapshot = [
      "- navigation [ref=e1]:",
      '  - link "Issues" [ref=e2]:',
      "    - /url: /issues",
      "- main [ref=e3]:",
      '  - link "Issues" [ref=e4]:',
      "    - /url: /projects/a/issues",
    ].join("\n");
    const { page } = namedPage({ "link:Issues": 2, "link:Issues:exact": 2 }, snapshot);
    const target = await resolveClickTarget(page, { description: "Issues" });
    expect(target.kind).toBe("found");
    expect(page.locator).toHaveBeenLastCalledWith("aria-ref=e4");
  });
});

describe("clickDescribedElement", () => {
  it("解決できた要素をクリックする", async () => {
    const closeBtn = presentLocator();
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn((_role: string, opts?: { name?: string | RegExp }) => {
        if (opts?.name === "Close") return closeBtn;
        return empty;
      }),
      getByText: vi.fn(() => empty),
      locator: vi.fn(() => empty),
      ariaSnapshot: vi.fn().mockResolvedValue(""),
    } as unknown as Page;

    await clickDescribedElement(page, { description: "Close button (×) on the tutorial overlay" });
    expect(closeBtn.click).toHaveBeenCalled();
  });

  it("対象が無ければエラーにする", async () => {
    const empty = emptyLocator();
    const page = {
      getByRole: vi.fn(() => empty),
      getByText: vi.fn(() => empty),
      locator: vi.fn(() => empty),
      ariaSnapshot: vi.fn().mockResolvedValue("- heading \"Home\" [ref=e1]"),
    } as unknown as Page;

    await expect(
      clickDescribedElement(page, { description: "Nonexistent control" }),
    ).rejects.toThrow(/No element matching/);
  });
});

describe("clickDescribedElement when the name is ambiguous", () => {
  it("名前と一致しない言い回しでも、同点の候補があれば押さない", async () => {
    const { page, byRef } = namedPage({}, ROADMAP_SNAPSHOT);
    await expect(clickDescribedElement(page, { description: "Sprint 13 title link" })).rejects.toThrow(/nothing was clicked/);
    for (const loc of byRef.values()) expect(loc.click).not.toHaveBeenCalled();
  });

  it("何も押さず、ref 付きの候補をエラーで返す", async () => {
    const { page, byRef } = namedPage({ "link:Sprint 13": 2, "link:Sprint 13:exact": 2 }, ROADMAP_SNAPSHOT);
    await expect(clickDescribedElement(page, { description: "Sprint 13" })).rejects.toThrow(
      /nothing was clicked[\s\S]*ref=e92 link "Sprint 13" -> #version-2[\s\S]*ref=e164 link "Sprint 13" -> \/versions\/2/,
    );
    for (const loc of byRef.values()) expect(loc.click).not.toHaveBeenCalled();
  });
});

describe("clickToolHasTarget", () => {
  it("accepts ref without description", () => {
    expect(clickToolHasTarget({ ref: "e12" })).toBe(true);
    expect(clickToolHasTarget({ description: "Log in" })).toBe(true);
    expect(clickToolHasTarget({ description: "  ", ref: "" })).toBe(false);
    expect(clickToolHasTarget({})).toBe(false);
  });
});
