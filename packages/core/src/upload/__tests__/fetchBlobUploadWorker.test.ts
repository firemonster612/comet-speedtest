import { afterEach, expect, it, vi } from "vitest";

import { loadWorkerModule, settle } from "../../workers/__tests__/fakeWorkerScope";
import { makeUploadPayload } from "../uploadHelpers";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("counts each Blob on success and aborts the pending request on stop", async () => {
  const requests: Request[] = [];
  let respond!: (response: Response) => void;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    expect(init.body).toBeInstanceOf(Blob);
    const request = new Request(url, init);
    requests.push(request);
    return new Promise<Response>((resolve, reject) => {
      respond = resolve;
      request.signal.onabort = () => reject(request.signal.reason);
    });
  });
  const worker = await loadWorkerModule(() => import("../fetchBlobUploadWorker"));
  const payload = makeUploadPayload(1024 * 1024);
  const target = "http://x.test/u";
  worker.send({
    type: "start-upload",
    job: {
      workerId: "upload-0",
      target,
      runId: "r",
      chunkSizeBytes: payload.size,
      payload,
    },
  });
  expect(worker.events).toEqual([{ type: "ready", workerId: "upload-0" }]);
  for (const [index, bytes] of [65_536, 262_144, 1_048_576].entries()) {
    expect(requests).toHaveLength(index + 1);
    const request = requests[index]!;
    expect(request).toMatchObject({ url: target, method: "POST" });
    expect((await request.blob()).size).toBe(bytes);
    expect(worker.events).toHaveLength(index + 1);
    respond(new Response(null, { status: 204 }));
    await settle();
    expect(worker.events.at(-1)).toMatchObject({ type: "bytes", bytes });
  }
  worker.send({ type: "stop" });
  await settle();
  expect(requests).toHaveLength(4);
  expect(requests[3]!.signal.aborted).toBe(true);
  expect(worker.events).toHaveLength(4);
});
