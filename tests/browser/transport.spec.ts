import { expect, test } from "@playwright/test";

import { uploadFixtureOrigin } from "./uploadFixture";

test("a blocked port leaves a completed, data-limited result with both notices", async ({
  page,
}) => {
  await page.route("**/comet.config.json", (route) =>
    route.fulfill({
      json: {
        targets: {
          download: ["/fixture/blocked", uploadFixtureOrigin + "/data"],
          upload: "/unused",
          latency: "/fixture/blocked",
        },
        test: {
          selection: { phases: ["idle-latency", "download"], loadedLatency: false },
          latency: { idleRequests: 1 },
          download: { workers: 1, maxBytes: 65536 },
          sampling: { intervalMs: 100, warmupMs: 200, capMs: 1200 },
        },
      },
    }),
  );
  await page.route("**/fixture/blocked**", (route) => route.abort());
  await page.goto("http://127.0.0.1:4173/");
  await page.locator('[data-comet="action"]').click();
  await expect(page.getByText("Test complete.")).toBeVisible();
  await expect(
    page.getByText(
      "Some test ports were blocked on this network, so this test used fewer connections. Your line may be faster than shown.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Stopped early to limit data use.")).toBeVisible();
});

test("the widget explains a sustained drop in upload receipts", async ({ page }) => {
  await page.route("**/comet.config.json", (route) =>
    route.fulfill({
      json: {
        targets: {
          download: "/unused",
          upload: uploadFixtureOrigin + "/speedtest/upload",
          uploadReceipts: "/receipts",
        },
        test: {
          selection: { phases: ["upload"], loadedLatency: false },
          upload: {
            workers: 1,
            transport: "xhr-chunked",
            maxBytes: null,
            fallbackChunkSizeBytes: 65536,
          },
          sampling: { warmupMs: 500, capMs: 3000 },
        },
      },
    }),
  );
  let bytes = 0;
  let serverMs = 0;
  await page.route("**/receipts?*", (route) => {
    serverMs += 250;
    bytes += Math.max(1, 16 - serverMs / 250) * 10000;
    return route.fulfill({ json: { bytes, serverMs, nowMs: serverMs } });
  });
  await page.goto("http://127.0.0.1:4173/");
  await page.locator('[data-comet="action"]').click();
  await expect(page.getByText("Test complete.")).toBeVisible();
  await expect(
    page.getByText("Speed dropped during the test; showing the sustained rate."),
  ).toBeVisible();
});
