import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@comet-speedtest/internal-ui/components/ui/tabs";
import type { ReactNode } from "react";

export const SECTIONS = [
  { id: "endpoints", label: "Endpoints" },
  { id: "throughput", label: "Throughput" },
  { id: "sampling", label: "Sampling" },
  { id: "latency", label: "Latency" },
  { id: "theme", label: "Theme" },
  { id: "config", label: "Config" },
] as const;

export type Tab = (typeof SECTIONS)[number]["id"];

export function PlaygroundConfigBench({
  activeTab,
  onTab,
  renderPanel,
}: {
  activeTab: Tab;
  onTab: (tab: Tab) => void;
  renderPanel: (id: Tab) => ReactNode;
}) {
  return (
    <Tabs
      className="flex-col gap-8"
      onValueChange={(value) => onTab(value as Tab)}
      value={activeTab}
    >
      <TabsList aria-label="Configuration" className="ls-sections" variant="line">
        {SECTIONS.map(({ id, label }) => (
          <TabsTrigger key={id} value={id}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {SECTIONS.map(({ id }) => (
        <TabsContent key={id} value={id}>
          {renderPanel(id)}
        </TabsContent>
      ))}
    </Tabs>
  );
}
