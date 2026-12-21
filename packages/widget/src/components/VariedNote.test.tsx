import { normalizeConfig } from "@comet-speedtest/core";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { VariedNote } from "./VariedNote";

const download = { cv: 0.1, variable: true, varied: true, low: 80e6, high: 114e6 };
const upload = { ...download, low: 960e6, high: 1.24e9 };

function render(
  down: typeof download | null,
  up: typeof upload | null,
  variedNote?: string,
) {
  const { content } = normalizeConfig({
    targets: { download: "/d", upload: "/u" },
    content: variedNote === undefined ? {} : { variedNote },
  });
  return renderToString(
    <VariedNote
      variability={{ download: down, upload: up }}
      text={content.variedNote}
    />,
  );
}

it("shows the download range once when both directions varied", () => {
  expect(render(download, upload)).toBe(
    '<p class="ls-subtitle">Your connection varied during the test, between 80.0 Mbps and 114 Mbps.</p>',
  );
});

it("formats the upload range in custom copy and respects an empty note", () => {
  expect(render(null, upload, "Peak {high}, low {low}")).toContain(
    "Peak 1.24 Gbps, low 960 Mbps",
  );
  expect(render(null, upload, "")).toBe("");
});

it("stays quiet when only the engine variability flag is set", () => {
  expect(render({ ...download, varied: false }, null)).toBe("");
  expect(render({ ...download, varied: false }, upload)).toContain("960 Mbps");
});
