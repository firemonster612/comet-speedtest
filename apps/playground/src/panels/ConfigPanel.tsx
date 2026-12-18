import { exportConfig, type RuntimeConfig } from "@comet-speedtest/config";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@comet-speedtest/internal-ui/components/ui/alert";
import { Button } from "@comet-speedtest/internal-ui/components/ui/button";
import { Input } from "@comet-speedtest/internal-ui/components/ui/input";
import { Textarea } from "@comet-speedtest/internal-ui/components/ui/textarea";
import { RefreshCcw, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Field, Panel, useDraftText } from "./shared";

export function ConfigPanel({
  config,
  configUrl,
  hasFetched,
  onImport,
  onReloadConfig,
  onConfigUrlChange,
  onResetFetched,
}: {
  config: RuntimeConfig;
  configUrl: string;
  hasFetched: boolean;
  onImport: (config: RuntimeConfig) => void;
  onReloadConfig: () => void;
  onConfigUrlChange: (url: string) => void;
  onResetFetched: () => void;
}) {
  const text = useMemo(() => exportConfig(config), [config]);
  const [draftText, setDraftText, resetDraftText] = useDraftText(text);
  const [error, setError] = useState("");

  return (
    <Panel>
      <div className="col-span-2 grid gap-3 border-b pb-5 max-md:col-span-1">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
          <Field label="Config URL">
            <Input
              value={configUrl}
              onChange={(event) => onConfigUrlChange(event.target.value)}
            />
          </Field>
          <Button onClick={onReloadConfig} type="button" variant="outline">
            <RefreshCcw aria-hidden="true" data-icon="inline-start" />
            Reload
          </Button>
        </div>
      </div>

      <div className="col-span-2 flex flex-col gap-3 max-md:col-span-1">
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!hasFetched}
            onClick={() => {
              resetDraftText();
              setError("");
              onResetFetched();
            }}
            variant="outline"
          >
            Reset to fetched config
          </Button>
          <Button
            onClick={() => {
              try {
                onImport(JSON.parse(draftText) as RuntimeConfig);
                resetDraftText();
                setError("");
              } catch (nextError) {
                setError(
                  nextError instanceof Error ? nextError.message : String(nextError),
                );
              }
            }}
          >
            Import JSON
          </Button>
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="[overflow-wrap:anywhere]">
              {error}
            </AlertDescription>
            <AlertAction>
              <Button
                aria-label="Dismiss import error"
                onClick={() => setError("")}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <X aria-hidden="true" />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        <Field label="Import or export JSON">
          <Textarea
            className="max-h-[52vh] min-h-[440px] overflow-auto font-mono text-xs"
            spellCheck={false}
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
          />
        </Field>
      </div>
    </Panel>
  );
}
