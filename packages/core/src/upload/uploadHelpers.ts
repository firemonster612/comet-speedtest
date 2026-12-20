export function makeUploadBuffer(size: number): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(size);
  for (let index = 0; index < chunk.length; index += 4096) {
    chunk[index] = index % 251;
  }
  return chunk;
}

const PATTERN_BYTES = 64 * 1024;

/**
 * The upload body every chunked upload worker sends. Workers receive the Blob by
 * reference and send slices of it, so the tab holds 64 KiB, not a copy per
 * worker.
 */
export function makeUploadPayload(size: number): Blob {
  const pattern = makeUploadBuffer(Math.min(size, PATTERN_BYTES));
  const parts = Array.from({ length: Math.ceil(size / pattern.length) }, () => pattern);
  return new Blob(parts).slice(0, size);
}

export function nextAdaptiveUploadBytes(options: {
  currentBytes: number;
  elapsedMs: number;
  targetMs: number;
  minBytes: number;
  maxBytes: number;
  maxGrowthFactor: number;
  alignBytes: number;
}): number {
  const {
    currentBytes,
    elapsedMs,
    targetMs,
    minBytes,
    maxBytes,
    maxGrowthFactor,
    alignBytes,
  } = options;
  if (minBytes >= maxBytes) {
    return maxBytes;
  }
  const desired = Math.round((currentBytes * targetMs) / elapsedMs);
  const bounded = Math.min(
    currentBytes * maxGrowthFactor,
    Math.max(Math.round(currentBytes / 2), desired),
  );
  const aligned = Math.round(bounded / alignBytes) * alignBytes;
  return Math.max(minBytes, Math.min(maxBytes, aligned));
}
