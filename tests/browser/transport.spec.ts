import { expect, type Page, test } from "@playwright/test";

import { tlsUploadFixtureOrigin, uploadFixtureOrigin } from "./uploadFixture";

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

async function runUpload(
  page: Page,
  receiptBytes: (serverMs: number) => number,
  content: Record<string, string | undefined>,
  {
    transport = "xhr-chunked",
    receiptsFailAfterMs = Infinity,
    uploadOrigin = uploadFixtureOrigin,
  } = {},
) {
  await page.route("**/comet.config.json", (route) =>
    route.fulfill({
      json: {
        content,
        targets: {
          download: "/unused",
          upload: uploadOrigin + "/speedtest/upload",
          uploadReceipts: "/receipts",
        },
        test: {
          selection: { phases: ["upload"], loadedLatency: false },
          upload: {
            workers: 1,
            transport,
            allowFallback: true,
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
    if (serverMs > receiptsFailAfterMs) return route.fulfill({ status: 502 });
    bytes += receiptBytes(serverMs);
    return route.fulfill({ json: { bytes, serverMs, nowMs: serverMs } });
  });
  await page.goto("http://127.0.0.1:4173/");
  await page.locator('[data-comet="action"]').click();
  await expect(page.getByText("Test complete.")).toBeVisible();
}

const defaultDrop = "Speed dropped during the test; showing the sustained rate.";
for (const [label, text] of [
  ["default", undefined],
  ["custom", "Upload speed fell."],
  ["blank", ""],
] as const) {
  test(`the widget handles a ${label} speed drop notice`, async ({ page }) => {
    await runUpload(page, (serverMs) => Math.max(1, 16 - serverMs / 250) * 10000, {
      speedDropNotice: text,
    });
    await expect(page.getByText(defaultDrop)).toHaveCount(text === undefined ? 1 : 0);
    if (text) await expect(page.getByText(text)).toBeVisible();
  });
}

const defaultNote = "Browser tests can underestimate speeds above 1 Gbit/s.";
for (const [label, text] of [
  ["default", undefined],
  ["custom", "For higher speeds, try our desktop test."],
  ["blank", ""],
] as const) {
  test(`the widget handles a ${label} high-speed note`, async ({ page }) => {
    await runUpload(page, () => 50_000_000, { highSpeedNote: text });
    await expect(page.locator('[data-comet-metric="upload"]')).toHaveAttribute(
      "data-comet-value",
      "1600000000",
    );
    await expect(page.getByText(defaultNote)).toHaveCount(text === undefined ? 1 : 0);
    if (text) await expect(page.getByText(text)).toBeVisible();
  });
}

test("a fast upload whose sink stops mid-upload completes on browser counts", async ({
  page,
}) => {
  await runUpload(page, () => 5_000_000, {}, { receiptsFailAfterMs: 750 });
  await expect(page.locator('[data-comet="widget"]')).toHaveAttribute(
    "data-status",
    "complete",
  );
});

test.describe("HTTPS without HTTP/2", () => {
  test.use({ ignoreHTTPSErrors: true });

  test("a streaming upload that fails on HTTP/1.1 retries over XHR with receipts", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "only Chromium streams upload bodies");
    // Without Timing-Allow-Origin an HTTPS origin's protocol is unknown, so Comet
    // plans HTTP/2 and streams; Chromium refuses a streaming body on HTTP/1.1.
    await runUpload(
      page,
      () => 500_000,
      {},
      {
        transport: "fetch-stream",
        uploadOrigin: tlsUploadFixtureOrigin + "/no-tao",
      },
    );
    await expect(page.locator('[data-comet="widget"]')).toHaveAttribute(
      "data-status",
      "complete",
    );
  });
});
