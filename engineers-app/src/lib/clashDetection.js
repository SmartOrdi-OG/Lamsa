// Basic design-check (clash detection) — the third ranked gap toward
// matching professional CAD/BIM tools: a quick pass that flags a handful
// of layout mistakes that are easy to make and easy to miss by eye once a
// plan has more than a few elements. This is explicitly an ADVISORY list
// for the engineer to review, not a hard block — same spirit as a real
// BIM clash report (it surfaces candidates, a human judges them; e.g. a
// column flagged as overlapping a wall might be a perfectly intentional
// embedded structural column, not a mistake).
//
// Every check below reduces to ONE geometry primitive: do two oriented
// rectangles (OBBs — oriented bounding boxes) overlap with positive area?
// A wall (room edge or standalone) is a thin rectangle along its
// centerline; a column is a small square; a stair is an axis-aligned
// rectangle (this app only supports 0/90/180/270 rotations, so
// planGeometry.js's stairEffectiveFootprint already folds rotation into
// a plain width/depth swap — no angled stairs to represent). A room's own
// footprint is its own OBB too, so "do two rooms overlap" is the exact
// same test — and correctly does NOT flag two rect rooms that only touch
// along a shared wall, since a shared edge has zero overlap area.
//
// Room-room overlap is EXACT for two rectangular rooms (the common case).
// For any check involving a free-form (polygon) room, this uses the
// room's own axis-aligned bounding box rather than its exact polygon
// shape — a deliberate, documented approximation (same tradeoff as this
// codebase's other acknowledged simplifications: circular rooms as
// 24-gon approximations, flat-slab roofs): it can occasionally flag two
// oddly-shaped rooms whose bounding boxes overlap but whose actual
// footprints don't quite touch. Given this is advisory, not blocking,
// that's an acceptable false-positive rate for a v1 check.
import { WALL_T, COLUMN_SIZE, roomEdges, stairFootprint, stairMaxRiser, stairMaxRiserCodeRef } from "./build3d";
import { stairEffectiveFootprint, floorToFloorHeight } from "./planGeometry";

const MIN_OVERLAP = 0.02; // meters — ignores floating-point-noise-level touching

function obbAxisRect(cx, cy, w, h) {
  return { cx, cy, hw: Math.max(w, 0.001) / 2, hh: Math.max(h, 0.001) / 2, angle: 0 };
}

function obbFromSegment(p1, p2, thickness) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const length = Math.hypot(dx, dy) || 0.001;
  return { cx: (p1.x + p2.x) / 2, cy: (p1.y + p2.y) / 2, hw: length / 2, hh: thickness / 2, angle: Math.atan2(dy, dx) };
}

function obbCorners(o) {
  const cos = Math.cos(o.angle), sin = Math.sin(o.angle);
  return [
    [-o.hw, -o.hh], [o.hw, -o.hh], [o.hw, o.hh], [-o.hw, o.hh],
  ].map(([lx, ly]) => ({ x: o.cx + lx * cos - ly * sin, y: o.cy + lx * sin + ly * cos }));
}

// Separating Axis Theorem for two rectangles — only 4 candidate axes
// (each rectangle's own two edge normals) ever need checking for a
// pair of convex quadrilaterals this simple.
function obbOverlapDepth(a, b) {
  const axes = [
    { x: Math.cos(a.angle), y: Math.sin(a.angle) },
    { x: -Math.sin(a.angle), y: Math.cos(a.angle) },
    { x: Math.cos(b.angle), y: Math.sin(b.angle) },
    { x: -Math.sin(b.angle), y: Math.cos(b.angle) },
  ];
  const cornersA = obbCorners(a), cornersB = obbCorners(b);
  let minDepth = Infinity;
  for (const axis of axes) {
    const projA = cornersA.map((p) => p.x * axis.x + p.y * axis.y);
    const projB = cornersB.map((p) => p.x * axis.x + p.y * axis.y);
    const minA = Math.min(...projA), maxA = Math.max(...projA);
    const minB = Math.min(...projB), maxB = Math.max(...projB);
    const depth = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (depth <= 0) return 0; // a separating axis exists -- no overlap at all
    minDepth = Math.min(minDepth, depth);
  }
  return minDepth;
}

function obbOverlaps(a, b) {
  return obbOverlapDepth(a, b) > MIN_OVERLAP;
}

function roomFootprintObb(room) {
  if (room.points && room.points.length >= 3) {
    const xs = room.points.map((p) => p.x), ys = room.points.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    return obbAxisRect((minX + maxX) / 2, (minY + maxY) / 2, maxX - minX, maxY - minY);
  }
  return obbAxisRect(room.gx + room.gw / 2, room.gy + room.gh / 2, room.gw, room.gh);
}

function roomLabel(room, t) {
  return room.name || t("Room");
}

export function computeClashes(rooms, walls, columns, stairs, defaultWallHeight, t = (s) => s, standard = 'irc') {
  const issues = [];
  const floors = new Set([
    ...(rooms || []).map((r) => r.floor ?? 0),
    ...(walls || []).map((w) => w.floor ?? 0),
    ...(columns || []).map((c) => c.floor ?? 0),
    ...(stairs || []).map((s) => s.floor ?? 0),
  ]);

  floors.forEach((floor) => {
    const floorRooms = (rooms || []).filter((r) => (r.floor ?? 0) === floor);
    const floorWalls = (walls || []).filter((w) => (w.floor ?? 0) === floor);
    const floorColumns = (columns || []).filter((c) => (c.floor ?? 0) === floor);
    const floorStairs = (stairs || []).filter((s) => (s.floor ?? 0) === floor);

    // 1. Two rooms whose footprints genuinely overlap (not just share a wall)
    for (let i = 0; i < floorRooms.length; i++) {
      for (let j = i + 1; j < floorRooms.length; j++) {
        const ra = floorRooms[i], rb = floorRooms[j];
        if (obbOverlaps(roomFootprintObb(ra), roomFootprintObb(rb))) {
          issues.push({
            type: "room_overlap",
            floor,
            message: t("{a} and {b} overlap").replace("{a}", roomLabel(ra, t)).replace("{b}", roomLabel(rb, t)),
          });
        }
      }
    }

    // Every wall footprint on this floor (room edges + standalone walls),
    // each tagged with a human-readable source label for the message.
    const wallObbs = [];
    floorRooms.forEach((r) => {
      roomEdges(r).forEach((e) => wallObbs.push({ obb: obbFromSegment(e.p1, e.p2, WALL_T), label: roomLabel(r, t) }));
    });
    floorWalls.forEach((w, wi) => {
      wallObbs.push({ obb: obbFromSegment({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }, WALL_T), label: `${t("Wall")} ${wi + 1}` });
    });

    // 2. A column overlapping a wall (could be an intentional embedded
    // column -- flagged for review, not assumed to be wrong).
    floorColumns.forEach((c, ci) => {
      const size = c.size ?? COLUMN_SIZE;
      const cObb = obbAxisRect(c.x, c.y, size, size);
      wallObbs.forEach(({ obb, label }) => {
        if (obbOverlaps(cObb, obb)) {
          issues.push({
            type: "column_wall_overlap",
            floor,
            message: t("Column {n} overlaps {wall}").replace("{n}", String(ci + 1)).replace("{wall}", label),
          });
        }
      });
    });

    // 3. Two columns overlapping each other
    for (let i = 0; i < floorColumns.length; i++) {
      for (let j = i + 1; j < floorColumns.length; j++) {
        const a = floorColumns[i], b = floorColumns[j];
        const sizeA = a.size ?? COLUMN_SIZE, sizeB = b.size ?? COLUMN_SIZE;
        if (obbOverlaps(obbAxisRect(a.x, a.y, sizeA, sizeA), obbAxisRect(b.x, b.y, sizeB, sizeB))) {
          issues.push({ type: "column_column_overlap", floor, message: t("Two columns overlap") });
        }
      }
    }

    // 4. A stair whose footprint overlaps a wall -- stairs need clear,
    // unobstructed space along their whole run.
    floorStairs.forEach((s) => {
      const h = floorToFloorHeight(rooms || [], floor, defaultWallHeight);
      if (!(h > 0)) return;
      const { w: sw, d: sd } = stairEffectiveFootprint(h, s.rotation || 0, s.width);
      const sObb = obbAxisRect(s.x, s.y, sw, sd);
      wallObbs.forEach(({ obb, label }) => {
        if (obbOverlaps(sObb, obb)) {
          issues.push({ type: "stair_wall_overlap", floor, message: t("A stair overlaps {wall}").replace("{wall}", label) });
        }
      });

      // 5. Riser height over the applicable code's maximum. numSteps is
      // rounded to the nearest whole step toward a comfortable target
      // (build3d.js's stairFootprint) and floored at 4 regardless of
      // floor-to-floor height, so a short floor-to-floor height (or one
      // that just doesn't divide evenly) can silently produce a riser
      // taller than the code allows -- this is the one case that check
      // doesn't catch on its own.
      const { numSteps } = stairFootprint(h, s.width);
      const riser = h / numSteps;
      const maxRiser = stairMaxRiser(standard);
      if (riser > maxRiser + 1e-6) {
        issues.push({
          type: "stair_riser_too_tall",
          floor,
          message: t("Stair riser height {riser} cm exceeds the {ref} maximum of {max} cm")
            .replace("{riser}", (riser * 100).toFixed(1))
            .replace("{ref}", stairMaxRiserCodeRef(standard))
            .replace("{max}", (maxRiser * 100).toFixed(1)),
        });
      }
    });
  });

  return issues;
}
