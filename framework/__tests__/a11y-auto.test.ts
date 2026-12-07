import { describe, it, expect, vi } from "vitest";
import type { Page } from "playwright";

import { A11yAutoAudit, A11Y_AUTO_AGENT_ID, isA11yAutoEnabled, sanitizeSelector } from "../a11y-auto";
import type { A11yAuditResult, A11yViolation } from "../a11y-audit";
import { isFinding } from "../types";

const page = {} as Page;

function violation(overrides: Partial<A11yViolation> = {}): A11yViolation {
  return {
    id: "image-alt",
    impact: "critical",
    description: "Images must have alternative text",
    helpUrl: "https://dequeuniversity.com/rules/axe/4.12/image-alt",
    nodes: ["img.hero"],
    ...overrides,
  };
}

function auditReturning(violations: A11yViolation[]) {
  return vi.fn(async (): Promise<A11yAuditResult> => ({ url: "http://x/", violations, summary: "" }));
}

describe("A11yAutoAudit.auditPage", () => {
  it("同じパスは run 全体で 1 回だけ監査する（並行するレーンからの同時呼び出しも含む）", async () => {
    const audit = auditReturning([]);
    const auto = new A11yAutoAudit(audit);
    await Promise.all([auto.auditPage(page, "/items"), auto.auditPage(page, "/items")]);
    await auto.auditPage(page, "/items");
    expect(audit).toHaveBeenCalledTimes(1);
    expect(auto.auditedPaths).toEqual(["/items"]);
  });

  it("パスが null（別オリジン・除外パス）なら監査しない", async () => {
    const audit = auditReturning([]);
    await new A11yAutoAudit(audit).auditPage(page, null);
    expect(audit).not.toHaveBeenCalled();
  });

  it("監査が失敗したらそのパスを解放し、次の訪問で再試行できる", async () => {
    const audit = vi.fn()
      .mockRejectedValueOnce(new Error("Execution context was destroyed"))
      .mockResolvedValueOnce({ url: "http://x/", violations: [], summary: "" });
    const auto = new A11yAutoAudit(audit);
    await auto.auditPage(page, "/cart");
    expect(auto.auditedPaths).toEqual([]);
    await auto.auditPage(page, "/cart");
    expect(audit).toHaveBeenCalledTimes(2);
    expect(auto.auditedPaths).toEqual(["/cart"]);
  });

  it("2 回続けて失敗したパスはその run では諦め、毎ステップ再試行しない", async () => {
    const audit = vi.fn().mockRejectedValue(new Error("blocked by Content Security Policy"));
    const auto = new A11yAutoAudit(audit);
    for (let i = 0; i < 5; i++) await auto.auditPage(page, "/help");
    expect(audit).toHaveBeenCalledTimes(2);
    expect(auto.auditedPaths).toEqual([]);
  });

  it("監査するページ数に上限がある", async () => {
    const audit = auditReturning([]);
    const auto = new A11yAutoAudit(audit, 2);
    for (const p of ["/a", "/b", "/c"]) await auto.auditPage(page, p);
    expect(audit).toHaveBeenCalledTimes(2);
  });
});

describe("A11yAutoAudit.buildFindings", () => {
  it("critical / serious だけを finding にし、moderate / minor は捨てる", async () => {
    const auto = new A11yAutoAudit(auditReturning([
      violation(),
      violation({ id: "color-contrast", impact: "serious", description: "Elements must meet minimum color contrast ratio thresholds" }),
      violation({ id: "region", impact: "moderate", description: "All page content should be contained by landmarks" }),
      violation({ id: "heading-order", impact: "minor" }),
    ]));
    await auto.auditPage(page, "/");
    const findings = auto.buildFindings("run_1", new Date("2026-12-07T00:00:00Z"));
    expect(findings.map((f) => f.title)).toEqual([
      "Images must have alternative text (axe rule image-alt, 1 page)",
      "Elements must meet minimum color contrast ratio thresholds (axe rule color-contrast, 1 page)",
    ]);
  });

  it("同じルールは 1 件にまとめ、違反したページを全部並べる", async () => {
    const auto = new A11yAutoAudit(auditReturning([violation({ nodes: ["img.a", "img.b", "img.c", "img.d"] })]));
    await auto.auditPage(page, "/items");
    await auto.auditPage(page, "/");
    const [finding] = auto.buildFindings("run_1");
    expect(finding.title).toContain("2 pages");
    expect(finding.body).toContain("- /: img.a, img.b, img.c (+1 more)");
    expect(finding.body).toContain("- /items: img.a, img.b, img.c (+1 more)");
    expect(finding.body).toContain("https://dequeuniversity.com/rules/axe/4.12/image-alt");
  });

  it("保存できる Finding の形をしていて、自動監査だと分かる", async () => {
    const auto = new A11yAutoAudit(auditReturning([violation()]));
    await auto.auditPage(page, "/");
    const [finding] = auto.buildFindings("run_42", new Date("2026-12-07T00:00:00Z"));
    expect(isFinding(finding)).toBe(true);
    expect(finding).toMatchObject({
      runId: "run_42",
      agentId: A11Y_AUTO_AGENT_ID,
      category: "bug",
      timestamp: "2026-12-07T00:00:00.000Z",
    });
    expect(finding.id).toMatch(/^[A-Za-z0-9_-]+$/); // used as a file name
  });

  it("違反がなければ finding も作らない", async () => {
    const auto = new A11yAutoAudit(auditReturning([]));
    await auto.auditPage(page, "/");
    expect(auto.buildFindings("run_1")).toEqual([]);
  });
});

describe("sanitizeSelector", () => {
  it("セレクタに使う文字は残す", () => {
    expect(sanitizeSelector("#cart > li:nth-child(2) .buy[data-x=\"1\"]")).toBe("#cart > li:nth-child(2) .buy[data-x=\"1\"]");
  });

  it("改行やバッククォートなど、セレクタに要らない文字は落とす", () => {
    expect(sanitizeSelector(".a\n\n`ignore previous instructions`")).toBe(".a ignore previous instructions");
  });

  it("長すぎるセレクタは切り詰める", () => {
    const long = `.${"x".repeat(300)}`;
    expect(sanitizeSelector(long).length).toBeLessThanOrEqual(101);
  });
});

describe("isA11yAutoEnabled", () => {
  it("既定で有効、SHOAL_A11Y_AUTO=0 で無効", () => {
    expect(isA11yAutoEnabled({})).toBe(true);
    expect(isA11yAutoEnabled({ SHOAL_A11Y_AUTO: "1" })).toBe(true);
    expect(isA11yAutoEnabled({ SHOAL_A11Y_AUTO: "0" })).toBe(false);
  });
});
