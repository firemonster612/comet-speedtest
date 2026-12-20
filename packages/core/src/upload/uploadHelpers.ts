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
