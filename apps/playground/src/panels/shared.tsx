import type { RuntimeConfig } from "@comet-speedtest/config";
import { type TestFieldSpec, testFieldDefault } from "@comet-speedtest/config/fields";
import { Input } from "@comet-speedtest/internal-ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@comet-speedtest/internal-ui/components/ui/select";
import { Switch } from "@comet-speedtest/internal-ui/components/ui/switch";
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

export type ConfigUpdater = (mutator: (config: RuntimeConfig) => RuntimeConfig) => void;

/**
 * Editable draft text that resets whenever `committed` changes, discarding
 * unapplied edits cleanly without a `useEffect`.
 */
export function useDraftText(
  committed: string,
): readonly [string, (next: string) => void, () => void] {
  const [prevCommitted, setPrevCommitted] = useState(committed);
  const [draft, setDraft] = useState(committed);
  if (prevCommitted !== committed) {
    setPrevCommitted(committed);
    setDraft(committed);
  }
  return [draft, setDraft, () => setDraft(committed)] as const;
}

export function Panel({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-2 gap-x-5 gap-y-5 max-md:grid-cols-1">
      {children}
    </div>
  );
}

/** Labeled wrapping label — keeps the input/textarea associated for getByLabel. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      <span className="font-semibold">{label}</span>
      {children}
    </label>
  );
}

export function SwitchField({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm font-medium">
      <span className="font-semibold">{label}</span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export function SelectField({
  label,
  value,
  options,
  onValueChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onValueChange: (value: string) => void;
}) {
  const labelId = useId();

  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      <span className="font-semibold" id={labelId}>
        {label}
      </span>
      <Select
        items={options as Array<{ value: string; label: string }>}
        value={value}
        onValueChange={(next) => onValueChange(String(next))}
      >
        <SelectTrigger aria-labelledby={labelId} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function numberValue(value: string): number | undefined {
  if (value.trim() === "") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readTestValue(config: RuntimeConfig, spec: TestFieldSpec): unknown {
  const section = (config.test as Record<string, unknown> | undefined)?.[spec.section];
  return (section as Record<string, unknown> | undefined)?.[spec.key];
}

function setTestValue(
  onUpdate: ConfigUpdater,
  spec: TestFieldSpec,
  value: unknown,
): void {
  onUpdate((draft) => ({
    ...draft,
    test: {
      ...draft.test,
      [spec.section]: {
        ...(draft.test?.[spec.section] as Record<string, unknown> | undefined),
        [spec.key]: value,
      },
    },
  }));
}

/**
 * Renders a single tunable `test` field straight from its schema entry, using
 * shadcn controls. Range, step, label, control type, and default value all come
 * from the spec, so panels never re-declare them and cannot drift from validation.
 */
export function SchemaField({
  spec,
  config,
  onUpdate,
}: {
  spec: TestFieldSpec;
  config: RuntimeConfig;
  onUpdate: ConfigUpdater;
}) {
  const current = readTestValue(config, spec);
  const fallback = testFieldDefault(spec);

  if (spec.kind === "boolean") {
    return (
      <SwitchField
        checked={(current ?? fallback) === true}
        label={spec.label}
        onCheckedChange={(checked) => setTestValue(onUpdate, spec, checked)}
      />
    );
  }

  if (spec.kind === "enum") {
    return (
      <SelectField
        label={spec.label}
        options={(spec.allowed ?? []).map((option) => ({
          label: option,
          value: option,
        }))}
        value={String(current ?? fallback ?? "")}
        onValueChange={(next) => setTestValue(onUpdate, spec, next)}
      />
    );
  }

  const nullable = spec.kind === "nullableInteger";
  return (
    <DeferredNumberField
      current={current}
      fallback={fallback}
      nullable={nullable}
      onCommit={(value) => setTestValue(onUpdate, spec, value)}
      spec={spec}
    />
  );
}

function DeferredNumberField({
  spec,
  current,
  fallback,
  nullable,
  onCommit,
}: {
  spec: TestFieldSpec;
  current: unknown;
  fallback: ReturnType<typeof testFieldDefault>;
  nullable: boolean;
  onCommit: (value: number | null) => void;
}) {
  const committedText = useMemo(
    () => numberFieldText(current, fallback, nullable),
    [current, fallback, nullable],
  );
  const [draftText, setDraftText, resetDraftText] = useDraftText(committedText);
  const skipNextCommitRef = useRef(false);

  function commit(): void {
    if (skipNextCommitRef.current) {
      skipNextCommitRef.current = false;
      return;
    }
    const parsed = numberValue(draftText);
    resetDraftText();
    if (parsed === undefined) {
      if (nullable && draftText.trim() === "") {
        onCommit(null);
      }
      return;
    }
    onCommit(parsed);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.currentTarget.blur();
    }
    if (event.key === "Escape") {
      skipNextCommitRef.current = true;
      resetDraftText();
      event.currentTarget.blur();
    }
  }

  return (
    <Field label={spec.label}>
      <Input
        aria-valuemax={spec.max}
        aria-valuemin={spec.min}
        inputMode={spec.kind === "number" ? "decimal" : "numeric"}
        max={spec.max}
        min={spec.min}
        step={spec.step}
        type="number"
        value={draftText}
        onBlur={commit}
        onChange={(event) => setDraftText(event.target.value)}
        onKeyDown={handleKeyDown}
      />
    </Field>
  );
}

function numberFieldText(
  current: unknown,
  fallback: ReturnType<typeof testFieldDefault>,
  nullable: boolean,
): string {
  if (typeof current === "number" && Number.isFinite(current)) {
    return String(current);
  }
  if (nullable) {
    return "";
  }
  return typeof fallback === "number" && Number.isFinite(fallback)
    ? String(fallback)
    : "";
}
