// The proxy check (docs/library/core.md, "TCP proxies and download counting"):
// a server RTT below PROXY_RTT_RATIO of the browser's and at least
// PROXY_RTT_GAP_MS shorter means a proxy acknowledged the bytes. Both sides of
// the browser's use the median idle RTT, as the short-path gate does: jitter
// drags a path's minimum low. Paths whose median is under SHORT_PATH_MS cannot
// meet both, so they count in the browser.
const PROXY_RTT_RATIO = 0.3;
const PROXY_RTT_GAP_MS = 25;
export const SHORT_PATH_MS = 36;

/** Whether a server this much closer than the browser sees a proxy, not the browser. */
export function proxyBeside(serverRttMs: number, browserRttMs: number): boolean {
  return (
    serverRttMs < PROXY_RTT_RATIO * browserRttMs &&
    browserRttMs - serverRttMs >= PROXY_RTT_GAP_MS
  );
}
