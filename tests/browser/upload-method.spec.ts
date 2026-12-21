import { expect, test } from "@playwright/test";

import { uploadFixtureOrigin, uploadRequests } from "./uploadFixture";

// Modes of upload-fixture-server.mjs. One PUT before the workers start decides
// the method; every measured upload then uses it.
const servers = [
  { mode: "both", method: "PUT", fallback: null },
  { mode: "405", method: "POST", fallback: { reason: "http-error", status: 405 } },
  { mode: "no-cors", method: "POST", fallback: { reason: "network" } },
  { mode: "reset", method: "POST", fallback: { reason: "network" } },
  { mode: "hang", method: "POST", fallback: { reason: "timeout" } },
] as const;

for (const { mode, method, fallback } of servers) {
  test(`XHR uploads use ${method} against the ${mode} upload server`, async ({
    page,
  }, testInfo) => {
    // The upload server is shared by every project running in parallel.
    const path = `/put/${mode}/${testInfo.project.name}/upload`;
    await page.route("**/comet.config.json", (route) =>
      route.fulfill({
        json: {
          targets: { download: "/unused", upload: uploadFixtureOrigin + path },
          test: {
            selection: { phases: ["upload"], loadedLatency: false },
            upload: {
              workers: 2,
              transport: "xhr-chunked",
              maxBytes: null,
              fallbackChunkSizeBytes: 65536,
            },
            sampling: { warmupMs: 300, capMs: 1200 },
          },
          result: { submitUrl: "/fixture/results" },
        },
      }),
    );
    const config = page.waitForResponse("**/comet.config.json");
    await page.goto("http://127.0.0.1:4173/");
    await config;
    // While any route is set, Playwright answers Chromium's CORS preflights
    // itself. Remove them so the browser asks the upload server.
    await page.unrouteAll();
    const submission = page.waitForRequest("**/fixture/results");
    await page.locator('[data-comet="action"]').click();
    await expect(page.getByText("Test complete.")).toBeVisible({ timeout: 15_000 });
    const record = (await submission).postDataJSON() as {
      result: { diagnostics: Record<string, unknown> };
    };
    expect(record.result.diagnostics).toMatchObject({
      actualTransports: { upload: "xhr-chunked" },
      uploadMethod: method,
      uploadMethodFallback: fallback,
    });

    // The server saw the measured uploads in one method, after any PUT check.
    const methods = (await uploadRequests())
      .filter((upload) => upload.endsWith(` ${path}`))
      .map((upload) => upload.split(" ")[0])
      .join(" ");
    expect(methods).toMatch(
      method === "PUT" ? /^PUT( PUT)+$/ : /^(PUT )*POST( POST)*$/,
    );
  });
}
