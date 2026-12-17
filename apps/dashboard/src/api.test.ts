import { describe, it, expect } from "vitest";
import { clock, percentage, distribution } from "./api";
describe("training displays", () => {
  it("rounds a running clock up and clamps elapsed time", () => {
    expect(clock(59901)).toBe("1:00");
    expect(clock(-1)).toBe("0:00");
  });
  it("does not fabricate a percentage for an empty sample", () => {
    expect(percentage(0, 0)).toBe("—");
    expect(distribution([]).acpl).toBeNull();
  });
  it("weights groups by measured move counts", () => {
    const group = {
      phase: "opening",
      label: "Good",
      speed: "rapid",
      band: 1600,
      accuracy: 90,
    };
    const value = distribution([
      { ...group, n: 2, acpl: 10 },
      { ...group, n: 8, acpl: 20 },
    ]);
    expect(value.acpl).toBe(18);
    expect(value.counts.Good).toBe(10);
  });
});
