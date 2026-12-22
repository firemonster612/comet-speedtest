import { expect, test, type Page } from "@playwright/test";

import { uploadFixtureOrigin } from "./uploadFixture";

const productionApp = "http://127.0.0.1:4173/";
const note = "Couldn't measure on this connection.";

/** Runs the widget where one direction is slow and the server can't count it. */
async function runWithSlow(page: Page, slow: "download" | "upload") {
  const capMs = 1800;
  let record: unknown;
  await page.route("**/comet.config.json", (route) =>
    route.fulfill({
      json: {
        targets: {
          download: "/fixture/download.bin",
          ...(slow === "download" && { downloadReceipts: "/fixture/receipts" }),
          upload: `${uploadFixtureOrigin}/speedtest/upload`,
          uploadReceipts:
            slow === "upload"
              ? "/fixture/receipts"
              : `${uploadFixtureOrigin}/speedtest/upload/receipts`,
          latency: "/fixture/latency",
        },
        test: {
          // On a busy machine a moving rate would extend a phase for many seconds.
          download: { workers: 1, maxDurationMs: capMs },
          upload: {
            workers: 1,
            maxDurationMs: capMs,
            transport: "xhr-chunked",
            fallbackChunkSizeBytes: 65536,
          },
          sampling: { intervalMs: 150, warmupMs: 0, capMs, minMeasuredMs: capMs },
          latency: { idleRequests: 3, method: "HEAD" },
        },
        result: { submitUrl: "/fixture/results" },
      },
    }),
  );
  // Past 36 ms the server's counts are used for downloads too.
  await page.route("**/fixture/latency**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    await route.fulfill({ status: 204 });
  });
  await page.route("**/fixture/download.bin**", async (route) => {
    // Slow: 5 kB per 100 ms, under 0.5 Mbit/s.
    if (slow === "download") await new Promise((resolve) => setTimeout(resolve, 100));
    await route.fulfill({
      body: Buffer.alloc(slow === "download" ? 5000 : 512 * 1024, 1),
      contentType: "application/octet-stream",
    });
  });
  let polls = 0;
  await page.route("**/fixture/receipts**", async (route) => {
    polls += 1;
    // A download the server can't count, or an upload it received 2 kB of per poll.
    await route.fulfill(
      slow === "download"
        ? { status: 409, json: { uncounted: "shared-connection" } }
        : { json: { bytes: polls * 2000, serverMs: polls * 250, nowMs: polls * 250 } },
    );
  });
  await page.route("**/fixture/results", async (route) => {
    record = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await page.goto(productionApp);
  await page.locator('[data-comet="action"]').click();
  const widget = page.locator('[data-comet="widget"]');
  await expect(widget).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect.poll(() => record).toBeDefined();
  return { widget, record };
}

for (const [slow, measured, reason] of [
  ["upload", "download", "too-little-data"],
  ["download", "upload", "no-reliable-count"],
] as const) {
  test(`an unmeasurable ${slow} leaves the ${measured} on screen`, async ({ page }) => {
    const { widget, record } = await runWithSlow(page, slow);

    const missing = widget.locator(`[data-comet-metric="${slow}"]`);
    await expect(missing).toContainText(note);
    await expect(missing).not.toHaveAttribute("data-comet-value");
    const shown = widget.locator(`[data-comet-metric="${measured}"]`);
    await expect(shown).toHaveAttribute("data-comet-value", /^\d/);
    await expect(shown).not.toContainText(note);
    await expect(widget.locator('[data-comet="error"]')).toHaveCount(0);

    // Its live samples read too high, so the chart draws only the measured one.
    await widget.getByRole("button", { name: "Details" }).click();
    const chart = widget.getByRole("img", { name: "Speed over time" });
    await expect(chart.locator("path[d]")).not.toHaveCount(0);
    await expect(chart).toContainText(measured, { ignoreCase: true });
    await expect(chart).not.toContainText(slow, { ignoreCase: true });

    expect(record).toMatchObject({
      result: {
        [slow]: null,
        [measured]: { bitsPerSecond: expect.any(Number) },
        diagnostics: { unmeasured: { [slow]: reason, [measured]: null } },
      },
    });
  });
}
