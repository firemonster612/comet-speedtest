import type { ReactNode } from "react";

// Two smooth folds. Reversing the order of the strands at each bend twists
// the ribbon, then the strands converge at the edge of the readout.
const strands = Array.from({ length: 29 }, (_, index) => {
  const t = index / 28;
  const crest = 18 + 194 * t;
  const trough = 302 - 198 * t;
  return (
    <path
      key={index}
      vectorEffect="non-scaling-stroke"
      d={`M-8 ${155 + 126 * t}
          C80 ${112 + 219 * t} ${95 + t * 100} ${crest} ${196 + t * 88} ${crest}
          S${332 + t * 34} ${trough} ${414 + t * 32} ${trough}
          S535 160 600 160`}
    />
  );
});

// Only a few strands carry a brighter travelling stroke.
const pulses = strands.filter((_, index) => index % 6 === 2);

// Animate the five pulses on their own layer so changing the dash offset
// doesn't repaint all 29 strands on every frame during measurement.
const ribbonProps = {
  fill: "none",
  preserveAspectRatio: "none",
  stroke: "currentColor",
  viewBox: "0 0 600 320",
};

type Direction = "download" | "upload";

function Ribbon({
  direction,
  phase,
}: {
  direction: Direction;
  phase: Direction | "idle";
}) {
  const active = phase === direction;
  return (
    <div
      aria-hidden="true"
      className={`ls-ribbon ls-${direction}`}
      data-active={phase === "idle" ? undefined : active}
    >
      <svg {...ribbonProps}>{strands}</svg>
      <svg {...ribbonProps}>{active ? <g className="ls-flow">{pulses}</g> : null}</svg>
    </div>
  );
}

export function Signal({
  children,
  phase = "idle",
}: {
  children: ReactNode;
  phase?: Direction | "idle";
}) {
  return (
    <div className="ls-signal">
      <Ribbon direction="download" phase={phase} />
      {children}
      <Ribbon direction="upload" phase={phase} />
    </div>
  );
}
