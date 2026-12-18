/** Once a single worker sustains >= 8 Mbps (~32 Mbps across 4 workers), OS
 * send buffers drain well inside warmup, so promote to continuous / max-chunk mode. */
export const FAST_UPLOAD_WORKER_BPS = 8_000_000;

export function makeUploadBuffer(size: number): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(size);
  for (let index = 0; index < chunk.length; index += 4096) {
    chunk[index] = index % 251;
  }
  return chunk;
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
  if (minBytes >= maxBytes || elapsedMs <= 0) {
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
