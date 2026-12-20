import { expect, test, type Page } from "@playwright/test";

import { uploadFixtureOrigin } from "./uploadFixture";

test("playground loads a profile, edits config, and runs a test", async ({ page }) => {
  await routeFixtureSpeedTest(page);
  await page.goto("http://127.0.0.1:4174/?config=/comet.config.json");

  await expect(
    page.getByRole("heading", { name: "Speed test playground" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Endpoints" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByLabel("Download URL")).toHaveValue("/fixture/download.bin");

  await page.getByRole("tab", { name: "Throughput" }).click();
  await page.getByLabel("Upload workers").fill("6");

  await page.getByRole("tab", { name: "Config" }).click();
  await expect(
    page.getByRole("textbox", { name: "Import or export JSON" }),
  ).toHaveValue(/"workers": 6/);
  const exportedText = await page
    .getByRole("textbox", { name: "Import or export JSON" })
    .inputValue();
  const exported = JSON.parse(exportedText) as {
    targets: { download: string; upload: string };
    test?: { upload?: { workers?: number } };
  };
  expect(exported.targets.download).toBe("/fixture/download.bin");
  expect(exported.test?.upload?.workers).toBe(6);

  await page.getByRole("tab", { name: "Endpoints" }).click();
  await page.getByRole("button", { name: /go/i }).click();
  await expect(page.getByText("Test complete.")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-comet="widget"]')).toHaveAttribute(
    "data-status",
    "complete",
  );
});

test("playground recovers fetched configs after transient 503 failures", async ({
  page,
}) => {
  let primaryCalls = 0;
  let otherCalls = 0;
  await page.route("http://127.0.0.1:4174/primary.json", async (route) => {
    primaryCalls += 1;
    if (primaryCalls === 1) {
      await route.fulfill({ status: 503, body: "unavailable" });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      json: {
        targets: { download: "/primary/download.bin", upload: "/primary/upload" },
      },
    });
  });
  await page.route("http://127.0.0.1:4174/other.json", async (route) => {
    otherCalls += 1;
    if (otherCalls === 1) {
      await route.fulfill({ status: 503, body: "unavailable" });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      json: { targets: { download: "/other/download.bin", upload: "/other/upload" } },
    });
  });

  await page.goto("http://127.0.0.1:4174/?config=/primary.json");
  await expect(page.getByText("Load failed")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Download URL")).toHaveValue("/primary/download.bin");

  await page.getByRole("tab", { name: "Config" }).click();
  await page.getByLabel("Config URL").fill("/other.json");
  await expect(page.getByText("Load failed")).toBeVisible();

  await page.getByRole("tab", { name: "Endpoints" }).click();
  await page.getByLabel("Upload URL").fill("/edited/upload");

  await page.goto("http://127.0.0.1:4174/");
  await expect(page.getByLabel("Download URL")).toHaveValue("/other/download.bin");
});

async function routeFixtureSpeedTest(page: Page): Promise<void> {
  await page.route("http://127.0.0.1:4174/comet.config.json", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        brand: {
          name: "Comet Lab",
          serverLabel: "Local lab profile",
        },
        targets: {
          download: "/fixture/download.bin",
          upload: `${uploadFixtureOrigin}/fixture/upload`,
          latency: "/fixture/latency",
        },
        result: {
          submitUrl: null,
          includeRawSamples: true,
        },
        test: {
          download: { workers: 1, maxDurationMs: 1000 },
          upload: {
            workers: 1,
            transport: "xhr-chunked",
            allowFallback: false,
            fallbackChunkSizeBytes: 1024,
            maxDurationMs: 1000,
          },
          sampling: {
            intervalMs: 150,
            samplesPerWindow: 1,
            measuredWindowCount: 6,
            warmupWindowCount: 0,
          },
          latency: {
            enabled: true,
            idleRequests: 1,
            loadedIntervalMs: 100,
            timeoutMs: 1000,
            method: "HEAD",
          },
        },
      },
    });
  });
  await page.route("**/fixture/download.bin?**", async (route) => {
    await route.fulfill({
      body: Buffer.alloc(512 * 1024, 1),
      contentType: "application/octet-stream",
      status: 200,
    });
  });
  await page.route("**/fixture/download.bin", async (route) => {
    await route.fulfill({
      body: Buffer.alloc(512 * 1024, 1),
      contentType: "application/octet-stream",
      status: 200,
    });
  });
  await page.route("**/fixture/latency", async (route) => {
    await route.fulfill({ status: 204 });
  });
}

test("editing one advertised URL preserves its neighbours", async ({ page }) => {
  await page.route("http://127.0.0.1:4174/multi.json", (route) =>
    route.fulfill({
      json: {
        targets: { download: ["/d", "https://other.test/d"], upload: "/upload" },
      },
    }),
  );
  await page.goto("http://127.0.0.1:4174/?config=/multi.json");
  await page.getByLabel("Download URL 2").fill("https://other.test/new");
  await page.getByRole("tab", { name: "Config" }).click();
  const exported = await page
    .getByRole("textbox", { name: "Import or export JSON" })
    .inputValue();
  expect(JSON.parse(exported).targets.download).toEqual([
    "/d",
    "https://other.test/new",
  ]);
});
