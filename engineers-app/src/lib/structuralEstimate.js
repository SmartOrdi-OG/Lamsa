import { roomArea, WALL_T, FOUNDATION_OVERHANG } from './build3d.js';

// Preliminary structural load estimate — item #5 of the Engineers
// roadmap. Scoped, per an explicit product decision, as an ESTIMATE ONLY:
// representative/typical load and soil-bearing values (not a specific
// code's mandated numbers), a deliberately simplified load path, and no
// claim of precision a licensed structural engineer's own calculation
// would carry. Every number here MUST be presented to the user with that
// framing (see StructuralReportModal.jsx's disclaimer banner) — this is
// informational, not a substitute for a stamped structural design.
//
// Why these specific values, and why they're the SAME across all three
// code standards (irc/eu/uae) rather than three different code-specific
// numbers like roomTypes.js does for room minimums: residential floor
// live loads commonly cited across ASCE 7 (~1.9 kPa / 40 psf), Eurocode
// EN 1991-1-1 Category A (1.5-2.0 kPa), and UAE/DBC practice all land in
// the same narrow 1.5-2.0 kPa band — picking one blended, honestly-labeled
// representative value is more defensible for a tool explicitly scoped
// as "estimate, not final design" than pretending three precise
// code-specific numbers exist when they don't meaningfully differ at
// this level of approximation.
export const ROOF_DEAD_LOAD_KPA = 4.8; // typical RC flat-roof slab + screed/insulation/waterproofing buildup
export const ROOF_LIVE_LOAD_KPA = 0.75; // non-accessible flat roof, maintenance access only — snow/wind NOT included
export const FLOOR_DEAD_LOAD_KPA = 4.0; // typical intermediate RC floor slab + tile/screed finish
export const LIVE_LOAD_RESIDENTIAL_KPA = 1.5; // residential/Category A occupancy, common ASCE7/Eurocode/UAE range
export const WALL_UNIT_WEIGHT_KN_M3 = 19; // typical finished masonry block/brick wall (both-side plaster included)
// A commonly used placeholder for ordinary firm soil pending a real
// geotechnical report (many presumptive-bearing tables cite ~100-150 kPa
// for stiff clay / medium-dense sand) — NEVER a substitute for an actual
// soil investigation at the real site. Always shown as an editable input
// in the UI, never silently assumed.
export const DEFAULT_SOIL_BEARING_KPA = 100;

// The footing width this app's 3D model actually draws today (a fixed
// visual default, see build3d.js's FOUNDATION_OVERHANG comment) — used
// only to flag when a room's calculated requirement exceeds it, not to
// change the drawing itself.
export const DRAWN_FOOTING_WIDTH_M = WALL_T + 2 * FOUNDATION_OVERHANG;

export function roomPerimeter(room) {
  if (room.points && room.points.length >= 3) {
    const pts = room.points;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      sum += Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }
    return sum;
  }
  return 2 * (room.gw + room.gh);
}

// Splits a rectangular slab's load between its short walls (length
// shortSpanM) and long walls (length longSpanM) using the standard
// 45-degree tributary-area ("yield line") method taught for RC slabs
// supported on 4 sides: corner lines at 45 degrees divide the slab into
// 2 triangles bearing on the short walls and 2 trapezoids bearing on the
// long ones. Past a 2:1 long/short ratio, common RC design practice
// treats the slab as spanning one-way only — essentially none of the
// load reaches the short walls, and the two long walls each carry half
// the total slab load directly. slabKpa is dead+live combined (kPa);
// the returned values are kN/m, the slab's contribution only (wall
// self-weight is uniform per linear meter regardless of span direction,
// so callers add it afterward).
export function computeTributaryWallLoads(shortSpanM, longSpanM, slabKpa) {
  if (!(shortSpanM > 0) || !(longSpanM > 0)) return { shortWallKnPerM: 0, longWallKnPerM: 0, isOneWay: false };
  if (longSpanM / shortSpanM >= 2) {
    return { shortWallKnPerM: 0, longWallKnPerM: slabKpa * shortSpanM / 2, isOneWay: true };
  }
  return {
    shortWallKnPerM: slabKpa * shortSpanM / 4,
    longWallKnPerM: slabKpa * shortSpanM / 2 - slabKpa * shortSpanM * shortSpanM / (4 * longSpanM),
    isOneWay: false,
  };
}

// Per-side (top/bottom/left/right) wall load for a RECTANGULAR room —
// top/bottom run along gw, left/right run along gh, matching the
// Opening.wall side labels in types.js. Returns null for a free-form
// (points-based) room: an arbitrary polygon has no unambiguous "short
// wall / long wall" pairing, so those keep the older area-averaged
// fallback in computeWallLoadKnPerM below instead.
export function computeWallLoadsBySide(room, wallHeight) {
  if (room.points && room.points.length >= 3) return null;
  const w = room.gw, h = room.gh;
  if (!(w > 0) || !(h > 0)) return null;

  const isRoof = room.has_roof !== false;
  const deadKpa = isRoof ? ROOF_DEAD_LOAD_KPA : FLOOR_DEAD_LOAD_KPA;
  const liveKpa = isRoof ? ROOF_LIVE_LOAD_KPA : LIVE_LOAD_RESIDENTIAL_KPA;
  const slabKpa = deadKpa + liveKpa;
  const wallSelfWeightKnPerM = (wallHeight || 2.7) * WALL_T * WALL_UNIT_WEIGHT_KN_M3;

  const shortSpan = Math.min(w, h), longSpan = Math.max(w, h);
  const { shortWallKnPerM, longWallKnPerM, isOneWay } = computeTributaryWallLoads(shortSpan, longSpan, slabKpa);
  const wIsShort = w <= h;
  const topBottom = (wIsShort ? shortWallKnPerM : longWallKnPerM) + wallSelfWeightKnPerM;
  const leftRight = (wIsShort ? longWallKnPerM : shortWallKnPerM) + wallSelfWeightKnPerM;
  return { isOneWay, top: topBottom, bottom: topBottom, left: leftRight, right: leftRight };
}

// One room's per-linear-meter wall load (slab reaction + wall
// self-weight) — the shared core of the footing estimate below AND of
// lintelEstimate.js's beam/lintel sizing over that room's own openings,
// so both use the exact same numbers rather than two subtly different
// formulas. For a rectangular room, wallLoadKnPerM is now the GOVERNING
// (highest-loaded) side from computeWallLoadsBySide above — the one
// that actually decides whether the footing is adequate — with the full
// per-side breakdown also returned for the report/lintel schedule to
// use. A free-form (points-based) room has no such breakdown (bySide is
// null) and keeps the previous area-averaged-across-the-whole-perimeter
// approximation. Neither path accumulates load from floors above/below
// — each room's walls carry only that room's own slab + their own
// self-weight.
export function computeWallLoadKnPerM(room, wallHeight) {
  const areaM2 = roomArea(room);
  const perimeterM = roomPerimeter(room);
  const isRoof = room.has_roof !== false;
  const deadKpa = isRoof ? ROOF_DEAD_LOAD_KPA : FLOOR_DEAD_LOAD_KPA;
  const liveKpa = isRoof ? ROOF_LIVE_LOAD_KPA : LIVE_LOAD_RESIDENTIAL_KPA;
  const slabLoadKn = areaM2 * (deadKpa + liveKpa);
  const wallSelfWeightKnPerM = (wallHeight || 2.7) * WALL_T * WALL_UNIT_WEIGHT_KN_M3;

  const bySide = computeWallLoadsBySide(room, wallHeight);
  const wallLoadKnPerM = bySide
    ? Math.max(bySide.top, bySide.bottom, bySide.left, bySide.right)
    : (perimeterM > 0 ? slabLoadKn / perimeterM + wallSelfWeightKnPerM : wallSelfWeightKnPerM);

  return { areaM2, perimeterM, isRoof, slabLoadKn, wallSelfWeightKnPerM, wallLoadKnPerM, bySide };
}

export function computeRoomLoad(room, wallHeight, soilBearingKpa) {
  const { areaM2, isRoof, slabLoadKn, wallLoadKnPerM, bySide } = computeWallLoadKnPerM(room, wallHeight);
  const requiredFootingWidthM = wallLoadKnPerM / soilBearingKpa;
  return {
    roomId: room.id,
    name: room.name,
    areaM2,
    isRoof,
    slabLoadKn,
    wallLoadKnPerM,
    bySide,
    requiredFootingWidthM,
    exceedsDrawnFooting: requiredFootingWidthM > DRAWN_FOOTING_WIDTH_M,
  };
}

// Groups by floor, matching how every other report in this app (clash
// detection, door/window schedule) is organized.
export function computeStructuralEstimate(rooms, wallHeight, soilBearingKpa) {
  const floors = Array.from(new Set(rooms.map((r) => r.floor ?? 0))).sort((a, b) => a - b);
  return floors.map((floor) => {
    const floorRooms = rooms.filter((r) => (r.floor ?? 0) === floor);
    const roomLoads = floorRooms.map((r) => computeRoomLoad(r, wallHeight, soilBearingKpa));
    const totalLoadKn = roomLoads.reduce((s, r) => s + r.slabLoadKn, 0);
    const footprintAreaM2 = roomLoads.reduce((s, r) => s + r.areaM2, 0);
    return { floor, rooms: roomLoads, totalLoadKn, footprintAreaM2 };
  });
}
