/-!
# fdlibm `log` and `exp`, as V8 computes `Math.log` and `Math.exp`

V8 implements these with the FreeBSD msun (fdlibm) routines in
`src/base/ieee754.cc`, which are not correctly rounded and differ from glibc's
`log`/`exp` (behind Lean's `Float.log`/`Float.exp`) in the last bit on a few
percent of inputs. The execution model uses this port so the differential test
can compare `estimateSteadyState` bit for bit. Proofs never depend on it.
-/

namespace Comet.Fdlibm

private def hiWord (x : Float) : UInt32 := (x.toBits >>> 32).toUInt32
private def loWord (x : Float) : UInt32 := x.toBits.toUInt32
private def fromWords (hi lo : UInt32) : Float := Float.ofBits ((hi.toUInt64 <<< 32) ||| lo.toUInt64)
/-- The high word read as the C `int32_t`. -/
private def signedHi (x : Float) : Int := let h := hiWord x; if h ≥ 0x80000000 then h.toNat - 2 ^ 32 else h.toNat
private def ofInt (k : Int) : Float := if k < 0 then -Float.ofNat k.natAbs else Float.ofNat k.toNat
/-- `2^k` for a normal exponent, built from bits like `INSERT_WORDS`. -/
private def pow2 (k : Int) : Float := Float.ofBits ((k + 1023).toNat.toUInt64 <<< 52)

private def ln2Hi : Float := Float.ofBits 0x3fe62e42fee00000
private def ln2Lo : Float := Float.ofBits 0x3dea39ef35793c76
private def two54 : Float := Float.ofBits 0x4350000000000000
private def Lg1 : Float := Float.ofBits 0x3FE5555555555593
private def Lg2 : Float := Float.ofBits 0x3FD999999997FA04
private def Lg3 : Float := Float.ofBits 0x3FD2492494229359
private def Lg4 : Float := Float.ofBits 0x3FCC71C51D8E78AF
private def Lg5 : Float := Float.ofBits 0x3FC7466496CB03DE
private def Lg6 : Float := Float.ofBits 0x3FC39A09D078C69F
private def Lg7 : Float := Float.ofBits 0x3FC2F112DF3E5244

/-- `__ieee754_log` -/
def log (x₀ : Float) : Float := Id.run do
  let mut x := x₀
  let mut hx := signedHi x
  let mut k : Int := 0
  if hx < 0x00100000 then
    if ((hiWord x &&& 0x7fffffff) ||| loWord x) == 0 then return -two54 / 0
    if hx < 0 then return (x - x) / 0
    k := k - 54
    x := x * two54
    hx := signedHi x
  if hx ≥ 0x7ff00000 then return x + x
  k := k + (hx / 2 ^ 20 - 1023)
  let hxm := hx.toNat &&& 0x000fffff
  let i := (hxm + 0x95f64) &&& 0x100000
  x := fromWords (hxm ||| (i ^^^ 0x3ff00000)).toUInt32 (loWord x)
  k := k + (i / 2 ^ 20 : Nat)
  let f := x - 1.0
  if (0x000fffff &&& (2 + hxm)) < 3 then
    if f == 0 then
      if k == 0 then return 0
      let dk := ofInt k
      return dk * ln2Hi + dk * ln2Lo
    let R := f * f * (0.5 - 0.33333333333333333 * f)
    if k == 0 then return f - R
    let dk := ofInt k
    return dk * ln2Hi - ((R - dk * ln2Lo) - f)
  let s := f / (2.0 + f)
  let dk := ofInt k
  let z := s * s
  let w := z * z
  let t1 := w * (Lg2 + w * (Lg4 + w * Lg6))
  let t2 := z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7)))
  let R := t2 + t1
  -- C: `i = hx - 0x6147a; j = 0x6b851 - hx; if ((i | j) > 0)`, i.e. both non-negative.
  if 0x6147a ≤ hxm ∧ hxm ≤ 0x6b851 then
    let hfsq := 0.5 * f * f
    if k == 0 then return f - (hfsq - s * (hfsq + R))
    return dk * ln2Hi - ((hfsq - (s * (hfsq + R) + dk * ln2Lo)) - f)
  else
    if k == 0 then return f - s * (f - R)
    return dk * ln2Hi - ((s * (f - R) - dk * ln2Lo) - f)

private def oThreshold : Float := Float.ofBits 0x40862E42FEFA39EF
private def uThreshold : Float := Float.ofBits 0xc0874910D52D3051
private def invln2 : Float := Float.ofBits 0x3ff71547652b82fe
private def P1 : Float := Float.ofBits 0x3FC555555555553E
private def P2 : Float := Float.ofBits 0xBF66C16C16BEBD93
private def P3 : Float := Float.ofBits 0x3F11566AAF25DE2C
private def P4 : Float := Float.ofBits 0xBEBBBD41C5D26BF1
private def P5 : Float := Float.ofBits 0x3E66376972BEA4D0
private def huge : Float := 1.0e300
private def twom1000 : Float := Float.ofBits 0x0170000000000000

/-- C's `(int)v`: truncation toward zero. -/
private def truncInt (v : Float) : Int :=
  if v < 0 then -((-v).floor.toUInt64.toNat : Int) else (v.floor.toUInt64.toNat : Int)

/-- `__ieee754_exp`, plus V8's `exp(1) = E` special case. -/
def exp (x₀ : Float) : Float := Id.run do
  let mut x := x₀
  let hxFull := hiWord x
  let negative := hxFull ≥ 0x80000000
  let hx := hxFull &&& 0x7fffffff
  if hx ≥ 0x40862E42 then
    if hx ≥ 0x7ff00000 then
      if ((hx &&& 0xfffff) ||| loWord x) != 0 then return x + x
      return if negative then 0.0 else x
    if x > oThreshold then return huge * huge
    if x < uThreshold then return twom1000 * twom1000
  let mut hi := 0.0
  let mut lo := 0.0
  let mut k : Int := 0
  if hx > 0x3fd62e42 then
    if hx < 0x3FF0A2B2 then
      -- V8 only: `if (x == 1.0) return E;` (the reduction below is 1 ulp off there).
      if x == 1.0 then return Float.ofBits 0x4005bf0a8b145769
      hi := if negative then x + ln2Hi else x - ln2Hi
      lo := if negative then -ln2Lo else ln2Lo
      k := if negative then -1 else 1
    else
      k := truncInt (invln2 * x + (if negative then -0.5 else 0.5))
      let t := ofInt k
      hi := x - t * ln2Hi
      lo := t * ln2Lo
    x := hi - lo
  else if hx < 0x3e300000 then
    return 1.0 + x
  let t := x * x
  let twopk := if k ≥ -1021 then pow2 k else pow2 (k + 1000)
  let c := x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))))
  if k == 0 then return 1.0 - ((x * c) / (c - 2.0) - x)
  let y := 1.0 - ((lo - (x * c) / (2.0 - c)) - hi)
  if k ≥ -1021 then
    if k == 1024 then return y * 2.0 * Float.ofBits 0x7FE0000000000000
    return y * twopk
  return y * twopk * twom1000

end Comet.Fdlibm
