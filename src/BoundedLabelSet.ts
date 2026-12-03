export const MAX_TRACKED_METRIC_LABEL_VALUES = 64;
export const METRIC_LABEL_OVERFLOW = "other";

/**
 * Bounds the number of distinct values emitted for an input-derived metric
 * label. The first `maxValues` distinct values resolve to themselves; every
 * later new value resolves to `other`. The set is permanent (no eviction):
 * evicting would let a client churn values and keep growing the number of
 * series retained under cumulative temporality.
 */
export class BoundedLabelSet {
  private readonly values = new Set<string>();

  constructor(
    private readonly maxValues: number = MAX_TRACKED_METRIC_LABEL_VALUES,
  ) {}

  public get size(): number {
    return this.values.size;
  }

  public resolve(value: string): string {
    if (this.values.has(value)) {
      return value;
    }
    if (this.values.size < this.maxValues) {
      this.values.add(value);
      return value;
    }
    return METRIC_LABEL_OVERFLOW;
  }
}
