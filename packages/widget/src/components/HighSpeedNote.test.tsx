import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { HighSpeedNote } from "./HighSpeedNote";

function render(downloadBps: number, uploadBps: number) {
  return renderToString(
    <HighSpeedNote downloadBps={downloadBps} uploadBps={uploadBps} text="High speed" />,
  );
}

it("shows one note only above 1.05 Gbit/s in either direction", () => {
  expect(render(955_000_000, 1_050_000_000)).toBe("");
  expect(render(1_050_000_000, 0)).toBe("");
  expect(render(1_050_000_001, 0)).toContain("High speed");
  expect(render(0, 1_050_000_001)).toContain("High speed");
  expect(render(2e9, 3e9).match(/High speed/g)).toHaveLength(1);
});
