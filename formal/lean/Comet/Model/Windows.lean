import Comet.Num

namespace Comet
variable {α : Type} [JsNum α]

structure SpeedSample (α : Type) where
  bytes : α
  durationMs : α
  warmup : Bool

def bitsPerSecond (bytes durationMs : α) : α := bytes * 8 * 1000 / durationMs

def measured (xs : List (SpeedSample α)) := xs.filter (!·.warmup)

def totalBytes (xs : List (SpeedSample α)) := xs.foldl (fun acc x => acc + x.bytes) 0
def totalMs (xs : List (SpeedSample α)) := xs.foldl (fun acc x => acc + x.durationMs) 0

def finalBitsPerSecond (xs : List (SpeedSample α)) : α :=
  let bins := measured xs
  let ms := totalMs bins
  if 0 < ms then bitsPerSecond (totalBytes bins) ms else 0

def arrivalRate (firstBytes lastBytes firstAt lastAt : α) : Option α :=
  if firstAt < lastAt then some (bitsPerSecond (lastBytes - firstBytes) (lastAt - firstAt)) else none

end Comet
