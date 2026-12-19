import { normalizeConfig } from "@comet-speedtest/config";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { SpeedTestWidget, type SpeedTestWidgetProps } from "./SpeedTestWidget";

const config = normalizeConfig({
  brand: { name: "Acme" },
  content: { title: "Acme Speed" },
  theme: { light: { primaryColor: "#0055cc" } },
  targets: { download: "/speedtest/download.bin", upload: "/speedtest/upload" },
});

let container: HTMLElement;

afterEach(() => container.remove());

async function render(props: Partial<SpeedTestWidgetProps>): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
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
