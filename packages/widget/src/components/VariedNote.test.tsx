import { normalizeConfig } from "@comet-speedtest/core";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { VariedNote } from "./VariedNote";

const download = { cv: 0.1, variable: true, varied: true, low: 80e6, high: 114e6 };
const upload = { ...download, low: 960e6, high: 1.24e9 };

function render(
  down: typeof download | null,
  up: typeof upload | null,
  variedUploadNote?: string,
) {
  const { content } = normalizeConfig({
    targets: { download: "/d", upload: "/u" },
    content: variedUploadNote === undefined ? {} : { variedUploadNote },
  });
  return renderToString(
    <VariedNote
      variability={{ download: down, upload: up }}
      downloadText={content.variedDownloadNote}
      uploadText={content.variedUploadNote}
    />,
  );
}

it("shows the download range once when both directions varied", () => {
  expect(render(download, upload)).toBe(
    '<p class="ls-subtitle">Download speed varied during the test, between 80.0 Mbps and 114 Mbps.</p>',
  );
});

it("shows the upload range when only the upload's own bins varied", () => {
  expect(render({ ...download, low: 238e6, high: 240e6 }, upload)).toContain(
    "Upload speed varied",
  );
});

it("formats the upload range in custom copy and respects an empty note", () => {
  expect(render(null, upload, "Peak {high}, low {low}")).toContain(
    "Peak 1.24 Gbps, low 960 Mbps",
  );
  expect(render(null, upload, "")).toBe("");
});

it("stays quiet about a range whose ends read the same", () => {
  expect(render({ ...download, low: 16.01e6, high: 16.04e6 }, null)).toBe("");
});

it("stays quiet when only the engine variability flag is set", () => {
  expect(render({ ...download, varied: false }, null)).toBe("");
  expect(render({ ...download, varied: false }, upload)).toBe(
    '<p class="ls-subtitle">Upload speed varied during the test, between 960 Mbps and 1.24 Gbps.</p>',
  );
});
