import { afterEach, expect, it, vi } from "vitest";

import { loadWorkerModule, settle } from "../../workers/__tests__/fakeWorkerScope";
import { makeUploadBodies, makeUploadBuffer } from "../uploadHelpers";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends the shared bodies whole, growing fourfold", async () => {
  const sent: Blob[] = [];
  const methods: string[] = [];
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      status = 200;
      upload = { onprogress: null };
      onload: (() => void) | null = null;
      onabort: (() => void) | null = null;
      timer: ReturnType<typeof setTimeout> | undefined;
      open(method: string) {
        methods.push(method);
      }
      send(body: Blob) {
        sent.push(body);
        this.timer = setTimeout(() => this.onload?.(), 0);
      }
      abort() {
        clearTimeout(this.timer);
        this.onabort?.();
      }
    },
  );
  const bodies = makeUploadBodies(1024 * 1024, 16 * 1024);
  const worker = await loadWorkerModule(() => import("../xhrChunkedUploadWorker"));
  worker.send({
    type: "start-upload",
    job: {
      workerId: "upload-0",
      target: "http://x.test/u",
      runId: "r",
      chunkSizeBytes: 1024 * 1024,
      bodies,
      method: "PUT",
    },
  });
  for (let index = 0; index < 3; index += 1) await settle();
  worker.send({ type: "stop" });
  await settle();

  // Instant replies grow each request fourfold, up to the largest body. No
  // request gets a Blob of its own.
  expect(sent.slice(0, 4)).toEqual([bodies[0], bodies[2], bodies[4], bodies[6]]);
  expect(sent.slice(0, 4).map((blob) => blob.size)).toEqual([
    16_384, 65_536, 262_144, 1_048_576,
  ]);
  expect(new Set(methods)).toEqual(new Set(["PUT"]));
});

it("builds bodies up to an uneven cap from one repeated pattern", async () => {
  const bodies = makeUploadBodies(50_000, 16 * 1024);
  expect(bodies.map((body) => body.size)).toEqual([16_384, 32_768, 50_000]);
  const pattern = makeUploadBuffer(16_384);
  const expected = Uint8Array.from({ length: 50_000 }, (_, i) => pattern[i % 16_384]!);
  expect(await bodies.at(-1)!.bytes()).toEqual(expected);
});
