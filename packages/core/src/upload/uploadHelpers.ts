export function makeUploadBuffer(size: number): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(size);
  for (let index = 0; index < chunk.length; index += 4096) {
    chunk[index] = index % 251;
  }
  return chunk;
}

const PATTERN_BYTES = 64 * 1024;

/**
 * The request bodies every XHR worker sends, doubling from 64 KiB to
 * `maxBytes`. Each body is built from the previous ones, so the browser stores
 * 64 KiB in all. Workers send these shared Blobs whole: the browser copies a
 * Blob slice into its blob storage until the worker's garbage collector frees
 * it, and slicing per request once held gigabytes there.
 */
export function makeUploadBodies(maxBytes: number): Blob[] {
  const pattern = makeUploadBuffer(Math.min(maxBytes, PATTERN_BYTES));
  const type = "application/octet-stream";
  const bodies = [new Blob([pattern], { type })];
  let largest = bodies[0]!;
  while (largest.size * 2 <= maxBytes) {
    largest = new Blob([largest, largest], { type });
    bodies.push(largest);
  }
  let rest = maxBytes - largest.size;
  if (rest > 0) {
    const parts: BlobPart[] = [largest];
    for (const body of [...bodies].reverse()) {
      if (body.size <= rest) {
        parts.push(body);
        rest -= body.size;
      }
    }
    if (rest > 0) parts.push(pattern.subarray(0, rest));
    bodies.push(new Blob(parts, { type }));
  }
  return bodies;
}

export function nextAdaptiveUploadBytes(options: {
  currentBytes: number;
  elapsedMs: number;
  targetMs: number;
  minBytes: number;
  maxBytes: number;
  maxGrowthFactor: number;
}): number {
  const { currentBytes, elapsedMs, targetMs, minBytes, maxBytes, maxGrowthFactor } =
    options;
  if (minBytes >= maxBytes) {
    return maxBytes;
  }
  const desired = Math.round((currentBytes * targetMs) / elapsedMs);
  const bounded = Math.min(
    currentBytes * maxGrowthFactor,
    Math.max(Math.round(currentBytes / 2), desired),
  );
  return Math.max(minBytes, Math.min(maxBytes, bounded));
}
