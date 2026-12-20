import { expect, test } from "@playwright/test";

test("playground loads a profile, edits config, and runs a test", async ({ page }) => {
  await page.route("http://127.0.0.1:4174/comet.config.json", async (route) => {
    const response = await route.fetch();
    const profile = await response.json();
    await route.fulfill({
      response,
      json: {
        ...profile,
        test: {
          download: { workers: 1 },
          upload: {
            workers: 1,
            transport: "xhr-chunked",
            fallbackChunkSizeBytes: 65536,
          },
          sampling: { warmupMs: 0, capMs: 1500 },
        },
      },
    });
  });
  await page.goto("http://127.0.0.1:4174/?config=/comet.config.json");

  await expect(
    page.getByRole("heading", { name: "Speed test playground" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Endpoints" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByLabel("Download URL")).toHaveValue(
    "/speedtest/download/large.bin",
  );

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
    targets: { download: string; uploadReceipts: string };
    test?: { upload?: { workers?: number } };
  };
  expect(exported.targets.download).toBe("/speedtest/download/large.bin");
  expect(exported.targets.uploadReceipts).toBe("/speedtest/upload/receipts");
  expect(exported.test?.upload?.workers).toBe(6);

  await page.getByRole("tab", { name: "Endpoints" }).click();
  const receipt = page.waitForResponse(
    (response) =>
      response.url().includes("/speedtest/upload/receipts?cometTest=") && response.ok(),
  );
  await page.getByRole("button", { name: /go/i }).click();
  expect((await (await receipt).json()).bytes).toBeGreaterThan(0);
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
