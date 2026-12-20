import Comet.Model.Windows

namespace Comet

def falling (rates : List Float) : Bool :=
  let n := Float.ofNat rates.length
  let sum := rates.foldl (· + ·) 0
  let squares := rates.foldl (fun a r => a + r * r) 0
  let weighted := rates.zipIdx.foldl (fun a p => a + Float.ofNat (p.2+1) * p.1) 0
  let mean := sum / n
  let xx := n * (n * n - 1) / 12
  let xy := weighted - (n + 1) * sum / 2
  let yy := JsFloat.max 0 (squares - sum * mean)
  let slope := xy / xx
  let se := Float.sqrt (JsFloat.max 0 (yy - xy * slope) / ((n - 2) * xx))
  decide (slope < -1.96 * se ∧ slope * (n - 1) < -0.05 * mean)

def variableRates (rates : List Float) : Bool :=
  let n := Float.ofNat rates.length
  let mean := rates.foldl (· + ·) 0 / n
  let squares := rates.foldl (fun sum r => sum + (r - mean) * (r - mean)) 0
  decide (mean > 0 ∧ Float.sqrt (squares / n) / mean > 0.05)

def assessRates (xs : List (SpeedSample Float)) (minimum tolerance : Float) (recent : Nat) : String :=
  let bins := measured xs
  let rates := bins.map fun x => bitsPerSecond x.bytes x.durationMs
  let n := bins.length
  if n < 3 ∨ totalMs bins < minimum then "-"
  else if falling rates then "trend"
  else
    let latest := finalBitsPerSecond bins
    if n < recent ∨ latest ≤ 0 then "-"
    else if (List.range (recent - 1)).any (fun i =>
        let prior := finalBitsPerSecond (bins.take (n - i - 1))
        decide ((prior - latest).abs > tolerance * latest)) then "-"
    else if variableRates rates then "-"
    else "stable"

end Comet
