import { normalizeConfig } from "@comet-speedtest/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SpeedTestWidget, type SpeedTestWidgetProps } from "./SpeedTestWidget";

const config = normalizeConfig({
  brand: { name: "Acme" },
  content: { title: "Acme Speed" },
  theme: { light: { primaryColor: "#0055cc" } },
  targets: { download: "/speedtest/download.bin", upload: "/speedtest/upload" },
});

let container: HTMLElement;
let root: Root;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(props: Partial<SpeedTestWidgetProps>): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(<SpeedTestWidget colorScheme="light" config={config} {...props} />),
  );
  return container.querySelector<HTMLElement>('[data-comet="widget"]')!;
}

describe("SpeedTestWidget", () => {
  it("takes brand, content and theme from a normalized config", async () => {
    const widget = await render({});

    expect(widget.querySelector("h1")?.textContent).toBe("Acme Speed");
    expect(widget.querySelector(".ls-brand")?.textContent).toBe("Acme");
    expect(widget.style.getPropertyValue("--primary")).toBe("#0055cc");
  });

  it("lets props override only the keys they define", async () => {
    const widget = await render({
      brand: { name: "Host" },
      // A host compiled without exactOptionalPropertyTypes can pass `undefined`.
      content: { title: undefined as unknown as string, subtitle: "Host subtitle" },
      theme: { light: { accentColor: "#ee2200" } },
    });

    expect(widget.querySelector("h1")?.textContent).toBe("Acme Speed");
    expect(widget.querySelector(".ls-subtitle")?.textContent).toBe("Host subtitle");
    expect(widget.querySelector(".ls-brand")?.textContent).toBe("Host");
    expect(widget.style.getPropertyValue("--accent")).toBe("#ee2200");
    expect(widget.style.getPropertyValue("--primary")).toBe("#0055cc");
  });
});

describe("beforeStart", () => {
  async function setup(
    beforeStart: NonNullable<SpeedTestWidgetProps["beforeStart"]>,
    beforeStartTimeoutMs?: number,
  ) {
    const onStart = vi.fn();
    const onError = vi.fn();
    const onResult = vi.fn();
    const probe = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", probe);
    const widget = await render({
      config: {
        targets: config.targets,
        test: {
          selection: { phases: ["idle-latency"] },
          latency: { idleRequests: 1, reachabilityCheck: false },
        },
      },
      beforeStart,
      beforeStartTimeoutMs,
      onStart,
      onError,
      onResult,
    });
    const button = () =>
      widget.querySelector<HTMLButtonElement>('[data-comet="action"]')!;
    const click = () => act(async () => button().click());
    return { widget, button, click, probe, onStart, onError, onResult };
  }

  function pendingCheck() {
    let finish!: (allowed: boolean) => void;
    const promise = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    return { check: vi.fn(() => promise), finish };
  }

  it("checks before the first probe and again on Run again", async () => {
    const check = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { click, widget, button, onStart, onResult, probe } = await setup(check);
    await click();
    expect(check).toHaveBeenCalledBefore(onStart);
    expect(onResult).toHaveBeenCalledOnce();
    expect(button().textContent).toContain("Run again");
    await click();
    expect(check).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenCalledOnce();
    expect(widget.dataset.status).toBe("idle");
    expect(button().textContent).toBe("Go");
  });

  it("quietly declines a start", async () => {
    const { click, widget, onStart, onError, probe, button } = await setup(() => false);
    await click();
    expect(onStart).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(widget.dataset.status).toBe("idle");
    expect(button().disabled).toBe(false);
  });

  it("reports a thrown error and checks again on retry", async () => {
    const cause = new Error("Session check failed");
    const check = vi
      .fn()
      .mockImplementationOnce(() => {
        throw cause;
      })
      .mockReturnValueOnce(true);
    const { click, onStart, onError, button } = await setup(check);
    await click();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ cause, message: cause.message }),
    );
    expect(onStart).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
    await click();
    expect(check).toHaveBeenCalledTimes(2);
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("releases a hung check and ignores late approval", async () => {
    const { check, finish } = pendingCheck();
    const { click, onStart, onError, button } = await setup(check, 10);
    await click();
    await act(async () => {
      await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "timeout" }));
    expect(button().disabled).toBe(false);
    await act(async () => finish(true));
    expect(onStart).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
  });

  it("disables the button and ignores repeated clicks until approval", async () => {
    const { check, finish } = pendingCheck();
    const { button, onStart, probe } = await setup(check);
    await act(async () => {
      button().click();
      button().click();
    });
    expect(button().disabled).toBe(true);
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().textContent).toBe("Checking…");
    expect(check).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    await act(async () => finish(true));
    expect(onStart).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledOnce();
  });

  it("ignores an approval after unmount", async () => {
    const { check, finish } = pendingCheck();
    const { click, onStart, onError, probe } = await setup(check);
    await click();
    act(() => root.unmount());
    await act(async () => finish(true));
    expect(onStart).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });
});

/** Runs a test without receipts and stops it during the upload. */
async function stopUpload(stopAtMs: number, downloadStallsMs = Infinity) {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (url: string) => {
    return new Response(null, { status: url.includes("/r") ? 404 : 204 });
  });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((message: { data: object }) => void) | null = null;
      private timer: ReturnType<typeof setInterval> | undefined;
      postMessage({ type, job }: { type: string; job: { workerId: string } }) {
        const phase = /^start-(download|upload)$/.exec(type)?.[1];
        if (!phase) return;
        const { workerId } = job;
        this.onmessage?.({ data: { type: "ready", workerId } });
        // Socket buffers take 48 Mbit/s while no request is answered.
        const startedAt = performance.now();
        this.timer = setInterval(() => {
          const at = performance.now();
          const stalled = phase === "download" && at - startedAt > downloadStallsMs;
          const bytes = stalled ? 0 : 300_000;
          this.onmessage?.({ data: { type: "bytes", phase, workerId, bytes, at } });
        }, 100);
      }
      terminate() {
        clearInterval(this.timer);
      }
    },
  );
  const widget = await render({
    config: normalizeConfig({
      targets: {
        download: "http://s.test/d",
        downloadReceipts: "http://s.test/r",
        upload: "http://s.test/u",
        uploadReceipts: "http://s.test/r",
        latency: "http://s.test/l",
      },
      test: {
        selection: {
          phases: ["idle-latency", "download", "upload"],
          loadedLatency: false,
        },
        download: { workers: 2 },
        upload: { workers: 2, transport: "xhr-chunked" },
        latency: { reachabilityCheck: false },
      },
    }),
  });
  for (const waitMs of [stopAtMs, 3000]) {
    await act(async () => {
      widget.querySelector<HTMLElement>('[data-comet="action"]')!.click();
      await vi.advanceTimersByTimeAsync(waitMs);
    });
  }
  vi.useRealTimers();
  expect(widget.dataset.status).toBe("aborted");
  return (phase: string) => {
    const metric = widget.querySelector(`[data-comet-metric="${phase}"]`);
    return {
      value: metric?.getAttribute("data-comet-value") ?? "",
      text: metric?.textContent ?? "",
    };
  };
}

// The download takes 4.5 s.
it.each([
  ["warmup", 5500],
  ["measurement", 8500],
])(
  "shows neither a speed nor an excuse for an upload stopped in its %s",
  async (_, stopAtMs) => {
    const metric = await stopUpload(stopAtMs);
    expect(Number(metric("download").value)).toBeGreaterThan(1);
    expect(metric("upload").value).toBe("");
    expect(metric("upload").text).not.toContain("0.00");
    expect(metric("upload").text).not.toContain("Couldn't measure");
  },
);

it("still says a finished download couldn't be measured when the upload is stopped", async () => {
  const metric = await stopUpload(10_000, 3000);
  expect(metric("download").text).toContain("Couldn't measure");
  expect(metric("upload").text).not.toContain("Couldn't measure");
});
