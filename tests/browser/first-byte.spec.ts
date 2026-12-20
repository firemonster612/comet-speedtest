import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";

test("idle latency extends the first-byte deadline for a slow download", async ({
  page,
}) => {
  await page.route("**/comet.config.json", (route) =>
    route.fulfill({
      json: {
        targets: {
          download: "/fixture/data",
          upload: "/fixture/upload",
          latency: "/fixture/ping",
        },
        test: {
          selection: {
            phases: ["idle-latency", "download"],
            loadedLatency: { download: false, upload: false },
          },
          latency: { idleRequests: 2, reachabilityCheck: false },
          download: { workers: 1, firstByteTimeoutMs: 200 },
          sampling: {
            intervalMs: 150,
            samplesPerWindow: 1,
            warmupWindowCount: 0,
            measuredWindowCount: 4,
          },
        },
      },
    }),
  );
  await page.route("**/fixture/ping**", async (route) => {
    await delay(110);
    await route.fulfill({ status: 204 });
  });
  await page.route("**/fixture/data**", async (route) => {
    await delay(500);
    await route.fulfill({ body: Buffer.alloc(512 * 1024, 1) });
  });
  await page.goto("http://127.0.0.1:4173/");
  await page.locator('[data-comet="action"]').click();
  const widget = page.locator('[data-comet="widget"]');
  await expect(widget).toHaveAttribute("data-status", /complete|error/);
  expect(await widget.locator('[data-comet="error"]').allTextContents()).toEqual([]);
  await expect(widget).toHaveAttribute("data-status", "complete");
});
