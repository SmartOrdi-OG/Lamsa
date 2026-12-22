import { resolveOpeningWidth, WALL_T } from './build3d.js';
import { computeWallLoadKnPerM, computeAccumulatedLoads, WALL_UNIT_WEIGHT_KN_M3 } from './structuralEstimate.js';

// Preliminary lintel/beam sizing over door and window openings — the
// natural follow-up to structuralEstimate.js's footing estimate, same
// "estimate only" framing (see StructuralReportModal.jsx's disclaimer
// banner, which covers this section too).
//
// Load model: a room's opening is treated as carrying the SAME
// per-linear-meter wall load already computed for that room
// (computeWallLoadKnPerM — slab reaction + full wall self-weight +,
// for a lower floor, whatever load computeAccumulatedLoads worked out
// is coming down from the floor(s) above it), applied as a uniform load
// across the opening's span. Real lintel
// design usually credits a masonry "relieving arch" that lets load
// disperse around the opening instead of bearing on it directly — this
// tool doesn't model that, so treating the full per-meter wall load as
// a UDL over the span is a deliberate OVER-estimate, not an exact one:
// appropriate for a tool that should err toward "lintel too big" rather
// than "too small" when it can't model the real relieving mechanism.
//
// A standalone wall (the separate `walls` array — not bound to any
// room) carries no slab reaction in this app's model, so its openings
// use self-weight-only loading instead.
//
// Suggested depth is a widely cited residential rule of thumb
// (span / LINTEL_DEPTH_RATIO) for a reinforced-concrete lintel — NOT a
// material-specific flexural design, since concrete grade/rebar or a
// steel section are never modeled here. The moment and shear values are
// the actual computed engineering quantities (simply-supported, uniform
// load) a real design would start from; the depth is only a rough
// starting point to sanity-check against, same spirit as the footing
// width estimate.
export const LINTEL_DEPTH_RATIO = 10;
export const LINTEL_WIDTH_M = WALL_T;

function lintelFromSpan(o, wallLoadKnPerM) {
  const span = resolveOpeningWidth(o);
  const momentKnm = (wallLoadKnPerM * span * span) / 8;
  const shearKn = (wallLoadKnPerM * span) / 2;
  return {
    id: o.id,
    kind: o.kind,
    span,
    wallLoadKnPerM,
    momentKnm,
    shearKn,
    suggestedDepthM: span / LINTEL_DEPTH_RATIO,
    suggestedWidthM: LINTEL_WIDTH_M,
  };
}

// One combined, floor-ordered list across both rooms and standalone
// walls, tagged D1/D2.../W1/W2... in the same room-then-wall,
// floor-ascending order scheduleExport.js's computeOpeningsSchedule
// uses — so tags here line up with the Door & Window Schedule's tags
// for cross-reference (both re-derive tags fresh each run, so an edit
// that adds/removes/reorders openings can renumber both the same way).
export function computeLintelSchedule(rooms, walls, defaultWallHeight, t = (s) => s) {
  const entries = [];
  const accumulatedAbove = computeAccumulatedLoads(rooms || [], defaultWallHeight);

  (rooms || []).forEach((room) => {
    const wallHeight = room.wall_height ?? defaultWallHeight;
    const { wallLoadKnPerM, bySide } = computeWallLoadKnPerM(room, wallHeight, accumulatedAbove.get(room.id) ?? 0);
    (room.openings || []).forEach((o) => {
      // Use this opening's own wall's tributary load when we have a
      // per-side breakdown (a rectangular room) -- a short wall carries
      // less than the room's governing (worst-case) wall, so sizing its
      // lintel off that instead of the room-wide max avoids
      // over-building it. A free-form room's edge doesn't map to
      // top/bottom/left/right, so it falls back to the room's single
      // wallLoadKnPerM, same as before.
      const loadForThisWall = (bySide && o.wall && bySide[o.wall] != null) ? bySide[o.wall] : wallLoadKnPerM;
      entries.push({ o, floor: room.floor ?? 0, location: room.name || t('Room'), wallLoadKnPerM: loadForThisWall, selfWeightOnly: false });
    });
  });

  (walls || []).forEach((wall, wi) => {
    const wallHeight = wall.height ?? defaultWallHeight;
    const wallLoadKnPerM = wallHeight * WALL_T * WALL_UNIT_WEIGHT_KN_M3;
    (wall.openings || []).forEach((o) => {
      entries.push({ o, floor: wall.floor ?? 0, location: `${t('Wall')} ${wi + 1}`, wallLoadKnPerM, selfWeightOnly: true });
    });
  });

  entries.sort((a, b) => a.floor - b.floor);

  let doorCount = 0;
  let winCount = 0;
  return entries.map((e) => {
    const tag = e.o.kind === 'door' ? `D${++doorCount}` : `W${++winCount}`;
    return { ...lintelFromSpan(e.o, e.wallLoadKnPerM), tag, floor: e.floor, location: e.location, selfWeightOnly: e.selfWeightOnly };
  });
}
