import Comet.Model.Windows
import Comet.Model.Latency
import Comet.Model.Bufferbloat

/-!
# `comet-model`: the Float model as a line-oriented executable

`differential.mjs` feeds it one case per line and compares each output line
with the real TypeScript. Numbers travel as 16-digit hex IEEE-754 bit
patterns, so both sides see bit-identical doubles; `-` is `null`.

Requests (`x` = number, `n` = count, `b` = 0/1):
* `M x`                    → `Math.log(x) Math.exp(x)`
* `P n x… p`               → `percentile`
* `F n x… p`               → `percentileFromSorted`
* `L n (b x)…`             → `aggregateLatency`: mean median iqm min max p95 jitter
* `B idle down up`         → `gradeBufferbloat`
* `S n (start end bps)…`   → `estimateSteadyState`
* `W spw ratio warmup measured method p n (start end dur bytes)…`
                           → `buildWindows` then `finalBitsPerSecond`
-/

open Comet

def hexDigit (c : Char) : Option Nat :=
  if '0' ≤ c ∧ c ≤ '9' then some (c.toNat - '0'.toNat)
  else if 'a' ≤ c ∧ c ≤ 'f' then some (c.toNat - 'a'.toNat + 10)
  else none

def parseFloat (s : String) : Option Float :=
  if s.length != 16 then none else
  (s.toList.foldlM (fun acc c => return acc * 16 + (← hexDigit c)) 0).map
    fun (bits : Nat) => Float.ofBits bits.toUInt64

def showFloat (x : Float) : String :=
  let digits := (Nat.toDigits 16 x.toBits.toNat)
  String.ofList (List.replicate (16 - digits.length) '0' ++ digits)

def showOpt : Option Float → String
  | some x => showFloat x
  | none => "-"

def gradeName : Grade → String
  | .A => "A" | .B => "B" | .C => "C" | .D => "D" | .F => "F"

/-- A tiny token reader over one request line. -/
abbrev Reader := StateT (List String) Option

def token : Reader String := do
  match ← get with
  | t :: rest => set rest; pure t
  | [] => failure

def num : Reader Float := do parseFloat (← token)
def nat : Reader Nat := do (← token).toNat?
def optNum : Reader (Option Float) := do
  let t ← token
  if t == "-" then pure none else some <$> parseFloat t

def times (n : Nat) (r : Reader β) : Reader (List β) :=
  (List.replicate n ()).mapM fun _ => r

def showDirection : Option (BufferbloatDirection Float) → List String
  | some d => [showFloat d.loadedLatencyMs, showFloat d.addedLatencyMs, gradeName d.grade]
  | none => ["-", "-", "-"]

def respond : Reader String := do
  match ← token with
  | "M" =>
    let x ← num
    pure s!"{showFloat (floatMath.log x)} {showFloat (floatMath.exp x)}"
  | "P" =>
    let xs ← times (← nat) num
    pure (showFloat (percentile xs (← num)))
  | "F" =>
    let xs ← times (← nat) num
    pure (showFloat (percentileFromSorted xs (← num)))
  | "L" =>
    let samples ← times (← nat) do
      let ok ← nat
      pure ({ ok := ok == 1, latencyMs := ← num } : LatencySample Float)
    let r := aggregateLatency samples
    pure (" ".intercalate ([r.meanMs, r.medianMs, r.iqmMs, r.minMs, r.maxMs, r.p95Ms, r.jitterMs].map showOpt))
  | "B" =>
    let r := gradeBufferbloat (← optNum) (← optNum) (← optNum)
    pure (" ".intercalate ([showOpt r.idleLatencyMs, showOpt r.loadedLatencyMs, showOpt r.addedLatencyMs,
      (r.grade.map gradeName).getD "-"] ++ showDirection r.download ++ showDirection r.upload))
  | "S" =>
    let windows ← times (← nat) do
      pure ({ index := 0, sampleCount := 0, sampleIndexes := [], warmup := false,
              startedAtMs := ← num, endedAtMs := ← num, averageBitsPerSecond := ← num } : SpeedWindow Float)
    pure (showFloat (estimateSteadyState floatMath windows))
  | "W" =>
    let cfg : SamplingConfig Float := {
      samplesPerWindow := ← nat, includePartialWindowAtLeastRatio := ← num,
      warmupWindowCount := ← nat, measuredWindowCount := ← nat,
      method := if (← token) == "percentile" then .percentile else .steadyState,
      percentile := ← num }
    let samples ← times (← nat) do
      pure ({ startedAtMs := ← num, endedAtMs := ← num, durationMs := ← num, bytes := ← num } : SpeedSample Float)
    let windows := buildWindows samples cfg
    let shown := windows.map fun w =>
      s!"{w.index}:{w.sampleCount}:{showFloat w.startedAtMs}:{showFloat w.endedAtMs}:" ++
      s!"{showFloat w.averageBitsPerSecond}:{",".intercalate (w.sampleIndexes.map toString)}:{w.warmup}"
    pure (" ".intercalate (shown ++ [showFloat (finalBitsPerSecond floatMath windows cfg)]))
  | _ => failure

partial def loop (stdin : IO.FS.Stream) (stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  let tokens := (line.trimAscii.toString.splitOn " ").filter (· ≠ "")
  match respond.run tokens with
  | some (out, []) => stdout.putStrLn out
  | _ => stdout.putStrLn s!"error: cannot parse request: {line.trimAscii}"
  loop stdin stdout

def main : IO Unit := do
  let stdout ← IO.getStdout
  loop (← IO.getStdin) stdout
  stdout.flush
