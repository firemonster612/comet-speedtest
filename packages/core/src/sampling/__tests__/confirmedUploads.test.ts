import { expect, it } from "vitest";

import { ConfirmedUploads } from "../confirmedUploads";
import { ArrivalRate } from "../windows";

it("counts a failed worker's answers over the whole time, not up to its last one", () => {
  const uploads = new ConfirmedUploads(new ArrivalRate(), 500);
  for (const id of ["a", "b", "never"]) uploads.sent(id);
  // Two workers share 1 Mbit/s until one fails at 2 s; the other gets it all.
  uploads.answered("a", 2000, 125_000);
  uploads.answered("b", 2000, 125_000);
  expect(uploads.answeredRate(0)).toBeNull();
  uploads.failed("a");
  uploads.failed("never");
  uploads.answered("b", 8000, 750_000);
  expect(uploads.answeredRate(0)).toBe(1_000_000);
});
