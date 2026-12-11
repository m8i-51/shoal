import { describe, it, expect } from "vitest";
import { browserContinuation } from "../continuation";

describe("browserContinuation", () => {
  it("asks an agent with an open scenario to record it or carry on with it", () => {
    expect(browserContinuation(7, true)).toBe(
      "[7 turns remaining] Your session is not over. If you have finished the scenario or cannot go further, record it with post_outcome. Otherwise carry on with it.",
    );
  });

  it("asks any other agent to carry on with its everyday work", () => {
    expect(browserContinuation(3, false)).toBe(
      "[3 turns remaining] Your session is not over. Carry on with your next piece of everyday work.",
    );
  });
});
