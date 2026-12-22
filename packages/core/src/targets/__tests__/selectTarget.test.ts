import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../config";
import {
  selectConfiguredTarget,
  selectTarget,
  TargetSelectionError,
} from "../selectTarget";

describe("selectTarget", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("selects the lowest latency once connected, whichever connects first", async () => {
    vi.useFakeTimers();
    // Each candidate's first request also opens its connection.
    const delays: Record<string, number[]> = {
      "/nyc/l": [60, 40, 45, 41],
      "/dal/l": [200, 90, 15, 16],
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
      await new Promise((done) => setTimeout(done, delays[String(url)]!.shift()));
      return new Response(null, { status: 204 });
    });

    const selection = selectTarget({
      targets: [
        {
          id: "nyc",
          label: "New York",
          targets: { download: "/nyc/d", upload: "/nyc/u", latency: "/nyc/l" },
        },
        {
          id: "dal",
          label: "Dallas",
          targets: { download: "/dal/d", upload: "/dal/u", latency: "/dal/l" },
        },
      ],
      fetch,
    });
    await vi.runAllTimersAsync();
    const selected = await selection;

    expect(selected.selected.id).toBe("dal");
    expect(selected.targets.download).toBe("/dal/d");
    expect(selected.diagnostics.candidates).toEqual([
      expect.objectContaining({ id: "nyc", latencyMs: 40, ok: true }),
      expect.objectContaining({ id: "dal", latencyMs: 15, ok: true }),
    ]);
  });

  it("keeps a slow candidate that answered before its time ran out", async () => {
    vi.useFakeTimers();
    let requests = 0;
    // 600 ms of delay: three round trips to connect, then one each.
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((resolve, reject) => {
          const ms = requests++ === 0 ? 1800 : 600;
          setTimeout(() => resolve(new Response(null, { status: 204 })), ms);
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        }),
    );
    const selection = selectTarget({
      targets: [{ id: "geo", targets: { download: "/d", upload: "/u" } }],
      fetch,
    });
    await vi.runAllTimersAsync();
    expect((await selection).diagnostics.candidates).toEqual([
      expect.objectContaining({ id: "geo", ok: true, latencyMs: 600 }),
    ]);
  });

  it("fails when the caller aborts after a candidate's first answer", async () => {
    const caller = new AbortController();
    let requests = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      if (requests++ === 0) return new Response(null, { status: 204 });
      caller.abort(new Error("caller aborted"));
      throw caller.signal.reason;
    });
    await expect(
      selectTarget({
        targets: [{ id: "nyc", targets: { download: "/d", upload: "/u" } }],
        fetch,
        signal: caller.signal,
      }),
    ).rejects.toBeInstanceOf(TargetSelectionError);
  });

  it("doesn't rank a candidate by how fast it refuses", async () => {
    vi.useFakeTimers();
    let requests = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      const refused = requests++ > 0;
      await new Promise((done) => setTimeout(done, refused ? 10 : 80));
      return new Response(null, { status: refused ? 429 : 204 });
    });
    const selection = selectTarget({
      targets: [{ id: "limited", targets: { download: "/d", upload: "/u" } }],
      fetch,
    });
    await vi.runAllTimersAsync();
    expect((await selection).diagnostics.candidates[0]).toMatchObject({
      latencyMs: 80,
    });
  });

  it("forces a target without probing other candidates", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    const selected = await selectTarget({
      strategy: "forced",
      targetId: "dal",
      targets: [
        { id: "nyc", targets: { download: "/nyc/d", upload: "/nyc/u" } },
        { id: "dal", targets: { download: "/dal/d", upload: "/dal/u" } },
      ],
      fetch,
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(selected.selected.id).toBe("dal");
  });

  it("throws a typed failure when every candidate fails", async () => {
    await expect(
      selectTarget({
        targets: [
          { id: "nyc", targets: { download: "/nyc/d", upload: "/nyc/u" } },
          { id: "dal", targets: { download: "/dal/d", upload: "/dal/u" } },
        ],
        fetch: vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(new Response(null, { status: 500 })),
        now: () => 0,
      }),
    ).rejects.toBeInstanceOf(TargetSelectionError);
  });

  it("times out probes even when a caller abort signal is present", async () => {
    vi.useFakeTimers();
    const fetch = pendingFetch();
    const caller = new AbortController();

    const selection = selectTarget({
      targets: [{ id: "nyc", targets: { download: "/nyc/d", upload: "/nyc/u" } }],
      fetch,
      now: () => 0,
      signal: caller.signal,
      timeoutMs: 50,
    });
    const expected = expect(selection).rejects.toMatchObject({
      diagnostics: {
        candidates: [
          expect.objectContaining({
            id: "nyc",
            ok: false,
            error: "Target selection timed out.",
          }),
        ],
      },
    });

    await vi.advanceTimersByTimeAsync(50);
    await expected;
  });

  it("lets the caller abort target selection before timeout", async () => {
    vi.useFakeTimers();
    const fetch = pendingFetch();
    const caller = new AbortController();

    const selection = selectTarget({
      targets: [{ id: "nyc", targets: { download: "/nyc/d", upload: "/nyc/u" } }],
      fetch,
      now: () => 0,
      signal: caller.signal,
      timeoutMs: 5_000,
    });
    const expected = expect(selection).rejects.toMatchObject({
      diagnostics: {
        candidates: [
          expect.objectContaining({
            id: "nyc",
            ok: false,
            error: "caller aborted",
          }),
        ],
      },
    });

    caller.abort(new Error("caller aborted"));
    await expected;
  });
});

describe("selectConfiguredTarget", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const profiles = [
    {
      id: "nyc",
      label: "New York",
      metadata: { region: "us-east" },
      targets: { download: "/nyc/d", upload: "/nyc/u" },
    },
    { id: "dal", targets: { download: "/dal/d", upload: "/dal/u" } },
  ];
  const baseUrl = "https://speed.example.test/";

  it("returns the config unchanged when it has no target profiles", async () => {
    const config = normalizeConfig({ targets: { download: "/d", upload: "/u" } });

    await expect(selectConfiguredTarget(config)).resolves.toEqual({
      config,
      selectedTarget: null,
    });
  });

  it("rebuilds the config around the configured profile", async () => {
    const config = normalizeConfig(
      {
        targets: { download: "/d", upload: "/u" },
        targetProfiles: profiles,
        targetSelection: { strategy: "forced", targetId: "nyc" },
      },
      { baseUrl },
    );

    const selected = await selectConfiguredTarget(config);

    expect(selected.config.targets.download).toEqual([
      "https://speed.example.test/nyc/d",
    ]);
    expect(selected.selectedTarget).toEqual({
      id: "nyc",
      label: "New York",
      metadata: { region: "us-east" },
    });
  });

  it("rejects with the abort reason when the caller aborts", async () => {
    for (const targetProfiles of [profiles, []]) {
      const config = normalizeConfig(
        { targets: { download: "/d", upload: "/u" }, targetProfiles },
        { baseUrl },
      );
      const controller = new AbortController();
      const reason = new Error("caller aborted");
      controller.abort(reason);

      await expect(
        selectConfiguredTarget(config, { signal: controller.signal }),
      ).rejects.toBe(reason);
    }
  });

  it("probes with the configured latency method and discards GET bodies", async () => {
    const cancelled: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const body = new ReadableStream({
        cancel: () => void cancelled.push(String(input)),
      });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const config = normalizeConfig(
      {
        targets: { download: "/d", upload: "/u" },
        targetProfiles: profiles,
        test: { latency: { method: "GET" } },
      },
      { baseUrl },
    );

    await selectConfiguredTarget(config);

    expect(new Set(fetch.mock.calls.map(([, init]) => init?.method))).toEqual(
      new Set(["GET"]),
    );
    expect(cancelled.sort()).toEqual(
      fetch.mock.calls.map(([url]) => String(url)).sort(),
    );
  });
});

function pendingFetch(): typeof globalThis.fetch {
  return vi.fn<typeof globalThis.fetch>(
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          return;
        }
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
}
