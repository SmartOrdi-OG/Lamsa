// Door/Window schedule — the standard architectural-drawing-set table
// listing every door and window in the project with a reference tag
// (D1, D2... for doors; W1, W2... for windows), its location and real
// dimensions, so each opening can be cross-referenced against the plan
// the same way every professional CAD tool's door/window schedule works
// (dxfExport.js marks each opening on the plan with this same tag).
// Tags are assigned fresh each time this runs, in a stable order (by
// floor, then room/wall insertion order, then position along it) — there
// is no persisted tag field on an opening, so re-running this after an
// edit that adds/removes/reorders openings can renumber the rest; that's
// the same tradeoff every other derived-on-export number in this app
// (room areas, dimension lines) already makes.
import { openingRowToShape } from "./build3d";

export function computeOpeningsSchedule(rooms, walls, defaultWallHeight, t = (s) => s) {
  const entries = [];

  (rooms || []).forEach((room) => {
    const wallHeight = room.wall_height ?? defaultWallHeight;
    (room.openings || []).forEach((o) => {
      entries.push({ o, floor: room.floor ?? 0, wallHeight, location: room.name || t("Room") });
    });
  });

  (walls || []).forEach((wall, wi) => {
    const wallHeight = wall.height ?? defaultWallHeight;
    (wall.openings || []).forEach((o) => {
      entries.push({ o, floor: wall.floor ?? 0, wallHeight, location: `${t("Wall")} ${wi + 1}` });
    });
  });

  entries.sort((a, b) => a.floor - b.floor);

  let doorCount = 0;
  let winCount = 0;
  return entries.map((e) => {
    // wallLength only affects the returned `start`, which this schedule
    // never uses — any value works here, so a large constant avoids
    // clamping width/height against a real wall's length for no reason.
    const shape = openingRowToShape(e.o, 9999, e.wallHeight);
    const tag = shape.isDoor ? `D${++doorCount}` : `W${++winCount}`;
    return {
      id: e.o.id,
      tag,
      kind: shape.isDoor ? "door" : "window",
      floor: e.floor,
      location: e.location,
      width: shape.width,
      height: shape.openH,
      sill: shape.sill,
    };
  });
}

// Map from opening id -> tag, for callers (dxfExport.js) that need to
// mark the schedule's tag directly on the plan next to each opening.
export function openingTagMap(rooms, walls, defaultWallHeight, t = (s) => s) {
  const map = new Map();
  computeOpeningsSchedule(rooms, walls, defaultWallHeight, t).forEach((row) => map.set(row.id, row.tag));
  return map;
}
