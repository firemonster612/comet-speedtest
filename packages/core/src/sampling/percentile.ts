const INSERTION_SORT_LIMIT = 64;

/** Fast numeric ascending sort (insertion sort for small arrays avoids comparator overhead). */
export function sortNumbersInPlace(values: number[]): void {
  const n = values.length;
  if (n <= 1) {
    return;
  }
  if (n <= INSERTION_SORT_LIMIT) {
    for (let i = 1; i < n; i += 1) {
      const key = values[i] as number;
      let j = i - 1;
      while (j >= 0 && (values[j] as number) > key) {
        values[j + 1] = values[j] as number;
        j -= 1;
      }
      values[j + 1] = key;
    }
    return;
  }
  values.sort((a, b) => a - b);
}

export function percentileFromSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  const lowerValue = sorted[lower] ?? 0;
  const upperValue = sorted[upper] ?? lowerValue;
  if (lower === upper) {
    return lowerValue;
  }
  return lowerValue + (upperValue - lowerValue) * (rank - lower);
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = values.slice();
  sortNumbersInPlace(sorted);
  return percentileFromSorted(sorted, p);
}
