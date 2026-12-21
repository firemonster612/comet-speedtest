// The proxy check (docs/library/core.md, "TCP proxies and download counting"):
// a server RTT below PROXY_RTT_RATIO of the browser's and at least
// PROXY_RTT_GAP_MS shorter. The browser's side is the median idle RTT, as in
// the short-path gate: jitter drags a path's minimum low. It means a proxy
// acknowledged the bytes only when the fastest probe also took SHORT_PATH_MS;
// under that, the download counts in the browser as on a short path.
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
