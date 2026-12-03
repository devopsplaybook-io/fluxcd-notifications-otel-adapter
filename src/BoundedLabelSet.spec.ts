import {
  BoundedLabelSet,
  MAX_TRACKED_METRIC_LABEL_VALUES,
  METRIC_LABEL_OVERFLOW,
} from "./BoundedLabelSet";

describe("BoundedLabelSet", () => {
  it("exports a default bound of 64 values and an other overflow label", () => {
    expect(MAX_TRACKED_METRIC_LABEL_VALUES).toBe(64);
    expect(METRIC_LABEL_OVERFLOW).toBe("other");
  });

  it("returns the first maxValues distinct values unchanged", () => {
    const set = new BoundedLabelSet(3);

    expect(set.resolve("a")).toBe("a");
    expect(set.resolve("b")).toBe("b");
    expect(set.resolve("c")).toBe("c");
    expect(set.size).toBe(3);
  });

  it("maps the maxValues+1th distinct value to other", () => {
    const set = new BoundedLabelSet(3);

    set.resolve("a");
    set.resolve("b");
    set.resolve("c");

    expect(set.resolve("d")).toBe("other");
    expect(set.size).toBe(3);
  });

  it("still resolves a previously seen value after overflow", () => {
    const set = new BoundedLabelSet(2);

    set.resolve("a");
    set.resolve("b");
    expect(set.resolve("c")).toBe("other");

    expect(set.resolve("a")).toBe("a");
    expect(set.resolve("b")).toBe("b");
  });

  it("does not consume a new slot for a repeated value", () => {
    const set = new BoundedLabelSet();

    set.resolve("a");
    set.resolve("a");
    set.resolve("a");

    expect(set.size).toBe(1);
  });

  it("never grows the set past maxValues under an overflow burst", () => {
    const set = new BoundedLabelSet(2);

    for (let i = 0; i < 10; i++) {
      set.resolve(`value-${i}`);
    }

    expect(set.size).toBe(2);
  });

  it("treats a non-positive bound as always over capacity", () => {
    const set = new BoundedLabelSet(0);

    expect(set.resolve("a")).toBe("other");
    expect(set.size).toBe(0);
  });
});
