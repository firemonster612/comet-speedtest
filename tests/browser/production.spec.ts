import { expect, test, type Page } from "@playwright/test";

import { uploadFixtureOrigin, uploadRequests } from "./uploadFixture";

test("production app loads runtime config and renders the speed test widget", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:4173/");

  await expect(
    page.getByRole("heading", { name: "Internet Speed Test" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /go/i })).toBeEnabled();
  // The pre-data-comet selectors hosts already use keep working.
  await expect(page.locator('.ls-widget[data-status="idle"] .ls-launch')).toBeVisible();
});

test("widget styles and host styles stay on their own side", async ({ page }) => {
  await page.goto("http://127.0.0.1:4173/");
  const widget = page.locator('[data-comet="widget"]');
  await expect(widget.locator('[data-comet="action"]')).toBeVisible();

  // A host page with its own global rules and tokens, and its own elements.
  await page.addStyleTag({
    content: `
      :root { --primary: rgb(0, 255, 0); }
      button { background: rgb(255, 0, 0); border: 4px solid orange; padding: 40px; text-transform: uppercase; }
      h1 { margin: 60px; color: rgb(0, 128, 0); text-decoration: underline; }
      @layer utilities {
        .host-card { padding: 24px; border: 2px solid rgb(0, 0, 255); }
      }
    `,
  });
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "host";
    host.innerHTML = "<button>Host</button><ul><li>Item</li></ul><h1>Host</h1>";
    document.body.append(host);
    // Host content in the widget's slot.
    const card = document.createElement("div");
    card.className = "host-card";
    card.innerHTML = "<h2>Card</h2><ul><li>Item</li></ul><button>Host</button>";
    document.querySelector(".ls-slot")?.append(card);
  });
  const style = (selector: string, property: string) =>
    page
      .locator(selector)
      .first()
      .evaluate(
        (element, name) => getComputedStyle(element).getPropertyValue(name),
        property,
      );

  // Host rules don't reach in: the widget's scoped reset and tokens win.
  expect(await style('[data-comet="widget"]', "--primary")).toBe("#5834df");
  expect(await style('[data-comet="action"]', "background-color")).toBe(
    "rgb(255, 255, 255)",
  );
  expect(await style(".production-theme button", "background-color")).toBe(
    "rgba(0, 0, 0, 0)",
  );
  expect(await style('[data-comet="action"]', "border-top-width")).toBe("0px");
  expect(await style('[data-comet="action"]', "padding-top")).toBe("10px");
  expect(await style(".production-theme button", "border-top-width")).toBe("1px");
  expect(await style(".production-theme button", "padding-top")).toBe("0px");
  expect(await style(".ls-title", "margin-top")).toBe("0px");
  expect(await style(".ls-title", "color")).toBe("rgb(35, 27, 64)");
  expect(await style(".ls-title", "text-decoration-line")).toBe("none");
  expect(await style('[data-comet="action"]', "text-transform")).toBe("none");

  // Host content in the slot keeps host and browser styles and inherits tokens.
  expect(await style(".host-card", "padding-top")).toBe("24px");
  expect(await style(".host-card", "border-top-width")).toBe("2px");
  expect(await style(".host-card", "--primary")).toBe("#5834df");
  expect(await style(".host-card h2", "font-size")).toBe("24px");
  expect(await style(".host-card ul", "list-style-type")).toBe("disc");
  expect(await style(".host-card button", "background-color")).toBe("rgb(255, 0, 0)");

  // Widget rules don't reach out: host elements keep host and browser styles.
  expect(await style("html", "--primary")).toBe("rgb(0, 255, 0)");
  expect(await page.locator("html").getAttribute("data-color-scheme")).toBeNull();
  expect(await style("#host button", "background-color")).toBe("rgb(255, 0, 0)");
  expect(await style("#host button", "font-family")).not.toContain("Comet");
  expect(await style("#host ul", "list-style-type")).toBe("disc");
  expect(await style("#host ul", "padding-left")).toBe("40px");
  expect(await style("#host h1", "font-size")).toBe("32px");
});

test("a failed run shows the widget's error notice", async ({ page }) => {
  await routeFixtureSpeedTest(page);
  await page.route("**/fixture/download.bin**", (route) =>
    route.fulfill({ status: 500 }),
  );

  await page.goto("http://127.0.0.1:4173/");
  await page.locator('[data-comet="action"]').click();

  const widget = page.locator('[data-comet="widget"]');
  await expect(widget).toHaveAttribute("data-status", "error", { timeout: 15_000 });
  await expect(widget.locator('[data-comet="error"]')).toBeVisible();
  await expect(widget.locator('[data-comet="status"]')).toHaveText("Test failed.");
});

test("production app completes a real worker-backed run against fixture endpoints", async ({
  page,
}) => {
  await routeFixtureSpeedTest(page);

  await page.goto("http://127.0.0.1:4173/");
  await page.getByRole("button", { name: /go/i }).click();

  await expect(page.getByText("Test complete.")).toBeVisible({ timeout: 15_000 });
  const details = page.getByRole("button", { name: "Details" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('[data-comet-metric="jitter"]')).toBeHidden();
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("img", { name: "Speed over time" })).toBeVisible();
  const quality = page.getByRole("region", { name: "Connection quality" });
  await expect(
    quality.getByRole("heading", { name: "Connection quality" }),
  ).toBeVisible();
  await expect(quality.getByText("Gaming", { exact: true })).toBeVisible();
  await expect(quality.getByText("Streaming", { exact: true })).toBeVisible();
  await expect(quality.getByText("Video calls", { exact: true })).toBeVisible();

  const widget = page.locator('[data-comet="widget"]');
  await expect(widget).toHaveAttribute("data-status", "complete");
  await expect(widget.locator('[data-comet="status"]')).toHaveText("Test complete.");
  for (const metric of [
    "download",
    "upload",
    "idle-latency",
    "download-latency",
    "upload-latency",
    "jitter",
  ]) {
    await expect(widget.locator(`[data-comet-metric="${metric}"]`)).toHaveAttribute(
      "data-comet-value",
      /^\d+(\.\d+)?(e[+-]?\d+)?$/,
    );
  }

  // Tooltips portal into the widget root, inside its scope and theme.
  await widget.getByRole("button", { name: "About Download", exact: true }).hover();
  await expect(widget.locator('[data-slot="tooltip-content"]')).toBeVisible();
});

test("production result submission posts once per completed run", async ({ page }) => {
  let submissionCount = 0;
  let postedBody: Record<string, unknown> | null = null;
  await routeFixtureSpeedTest(page, {
    submitUrl: "/fixture/results",
    uploadTransport: "auto",
  });
  await page.route("**/fixture/results", async (route) => {
    submissionCount += 1;
    postedBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 204 });
  });

  await page.goto("http://127.0.0.1:4173/");
  await page.getByRole("button", { name: /go/i }).click();

  await expect(page.getByText("Test complete.")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => submissionCount).toBe(1);
  await page.waitForTimeout(500);
  expect(submissionCount).toBe(1);
  expect(postedBody).toMatchObject({
    schemaVersion: "comet-result-record/v1",
    result: { runId: expect.any(String) },
    privacy: { rawSamples: "included" },
  });
  // The plain HTTP fixture should start on XHR and count server receipts.
  expect(postedBody).toMatchObject({
    result: {
      diagnostics: {
        uploadCounting: "server",
        uploadCountingFallback: null,
        uploadReceiptsStartMs: expect.any(Number),
        stopReason: { upload: "cap" },
        actualTransports: { upload: "xhr-chunked" },
        transport: "h1",
        connections: {
          upload: [
            { origin: uploadFixtureOrigin, protocol: "http/1.1", connections: 1 },
          ],
        },
        measurementBasis: { upload: "server upload receipts" },
        httpProtocol: { download: "http/1.1", upload: "http/1.1" },
      },
    },
  });
  const fallbackReasons = (
    postedBody as unknown as { result: { diagnostics: { fallbackReasons: string[] } } }
  ).result.diagnostics.fallbackReasons;
  const fellBackAtRuntime = fallbackReasons.some((reason) =>
    reason.includes("failed at runtime"),
  );
  expect(fellBackAtRuntime).toBe(false);
});

test("production runs against a configured target profile", async ({
  page,
}, testInfo) => {
  const requestedUrls: string[] = [];
  // The upload server is shared by every project running in parallel.
  const uploadPrefix = `${uploadFixtureOrigin}/${testInfo.project.name}`;
  await routeFixtureSpeedTest(page, {
    targets: {
      download: "/fixture/default/download.bin",
      upload: "/fixture/default/upload",
      latency: "/fixture/default/latency",
    },
    targetProfiles: [
      {
        id: "slow",
        label: "Slow",
        targets: {
          download: "/fixture/slow/download.bin",
          upload: `${uploadPrefix}/slow/upload`,
          latency: "/fixture/slow/latency",
        },
      },
      {
        id: "fast",
        label: "Fast",
        targets: {
          download: "/fixture/fast/download.bin",
          upload: `${uploadPrefix}/fast/upload`,
          latency: "/fixture/fast/latency",
        },
      },
    ],
    targetSelection: { strategy: "forced", targetId: "fast" },
  });
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (!url.includes("/fixture/slow/") && !url.includes("/fixture/fast/")) {
      await route.fallback();
      return;
    }
    if (url.includes("/fixture/fast/download.bin")) {
      requestedUrls.push(url);
      await route.fulfill({
        body: Buffer.alloc(512 * 1024, 1),
        contentType: "application/octet-stream",
        status: 200,
      });
      return;
    }
    await route.fulfill({ status: 204 });
  });

  await page.goto("http://127.0.0.1:4173/");
  await page.getByRole("button", { name: /go/i }).click();

  await expect(page.getByText("Test complete.")).toBeVisible({ timeout: 15_000 });
  expect(requestedUrls.some((url) => url.includes("/fixture/fast/download.bin"))).toBe(
    true,
  );
  const uploads = await uploadRequests();
  const sent = (path: string) =>
    uploads.some((upload) => upload.endsWith(` /${testInfo.project.name}/${path}`));
  expect(sent("fast/upload")).toBe(true);
  expect(sent("slow/upload")).toBe(false);
});

test("production applies theme variables from runtime config", async ({ page }) => {
  await routeFixtureSpeedTest(page, {
    theme: {
      colorScheme: "dark",
      primaryColor: "#2255aa",
      accentColor: "#dd7755",
      backgroundColor: "#111827",
      surfaceColor: "#1f2937",
      textColor: "#f9fafb",
      mutedTextColor: "#cbd5e1",
      borderColor: "#475569",
    },
  });

  await page.goto("http://127.0.0.1:4173/");
  // The theme lives on the widget root, never on the document.
  const widget = page.locator('[data-comet="widget"]');

  await expect(widget).toHaveAttribute("data-color-scheme", "dark");
  await expect(widget).toHaveAttribute("data-effective-color-scheme", "dark");
  await expect
    .poll(() =>
      widget.evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--primary").trim(),
      ),
    )
    .toBe("#2255aa");
  expect(await page.locator("html").getAttribute("data-color-scheme")).toBeNull();
});

test("production keeps long config errors within the viewport", async ({ page }) => {
  const longPath = `/fixture/${"download-segment-".repeat(40)}.bin`;
  const longUnknownField = `unexpected${"Field".repeat(80)}`;
  await page.route("**/comet.config.json", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        [longUnknownField]: true,
        content: {
          title: "Internet Speed Test",
          subtitle: `Endpoint failed: ${longPath}`,
        },
        targets: { download: "", upload: longPath },
      },
    });
  });

  await page.goto("http://127.0.0.1:4173/");
  await expect(page.getByRole("alert")).toContainText("config-invalid");
  await expect(page.getByRole("alert")).toContainText("targets.download");
  await expect(page.getByRole("alert")).toContainText(longUnknownField);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    )
    .toBe(true);
});

async function routeFixtureSpeedTest(
  page: Page,
  options: {
    submitUrl?: string;
    uploadTransport?: "auto" | "xhr-chunked";
    theme?: Record<string, string>;
    targets?: { download: string; upload: string; latency: string };
    targetProfiles?: Array<{
      id: string;
      label?: string;
      targets: { download: string; upload: string; latency: string };
    }>;
    targetSelection?: { strategy: "lowest-latency" | "forced"; targetId?: string };
  } = {},
): Promise<void> {
  // Allow time for receipt polls that carry over one 250 kB block: an upload
  // whose receipts count less reports no rate.
  const capMs = 1800;
  const targets = options.targets ?? {
    download: "/fixture/download.bin",
    upload: `${uploadFixtureOrigin}/speedtest/upload`,
    uploadReceipts: `${uploadFixtureOrigin}/speedtest/upload/receipts`,
    latency: "/fixture/latency",
  };
  await page.route("**/comet.config.json", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        targets,
        targetProfiles: options.targetProfiles,
        targetSelection: options.targetSelection,
        theme: options.theme,
        test: {
          download: { workers: 1, maxDurationMs: 1000 },
          upload: {
            workers: 1,
            transport: options.uploadTransport ?? "xhr-chunked",
            allowFallback: options.uploadTransport === "auto",
            fallbackChunkSizeBytes: 65536,
            maxDurationMs: capMs,
          },
          sampling: { intervalMs: 150, warmupMs: 0, capMs, minMeasuredMs: capMs },
          latency: {
            enabled: true,
            idleRequests: 1,
            loadedIntervalMs: 100,
            timeoutMs: 1000,
            method: "HEAD",
          },
        },
        result: { includeRawSamples: true, submitUrl: options.submitUrl ?? null },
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
