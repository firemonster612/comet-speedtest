import { afterEach, expect, it, vi } from "vitest";

import { loadWorkerModule, settle } from "../../workers/__tests__/fakeWorkerScope";
import { makeUploadPayload } from "../uploadHelpers";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends growing slices of the shared payload", async () => {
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
  const payload = makeUploadPayload(1024 * 1024);
  const worker = await loadWorkerModule(() => import("../xhrChunkedUploadWorker"));
  worker.send({
    type: "start-upload",
    job: {
      workerId: "upload-0",
      target: "http://x.test/u",
      runId: "r",
      chunkSizeBytes: payload.size,
      payload,
      method: "PUT",
    },
  });
  for (let index = 0; index < 3; index += 1) await settle();
  worker.send({ type: "stop" });
  await settle();

  // Instant replies grow each request fourfold, up to the payload's size.
  expect(sent.slice(0, 3).map((blob) => blob.size)).toEqual([
    65_536, 262_144, 1_048_576,
  ]);
  expect(new Set(methods)).toEqual(new Set(["PUT"]));
  expect(await sent[1]!.slice(0, 8).bytes()).toEqual(await payload.slice(0, 8).bytes());
});
