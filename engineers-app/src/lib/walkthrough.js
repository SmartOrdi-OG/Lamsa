import { computeFloorBaseYMap } from './build3d.js';

// Automated camera path for a recorded video walkthrough: an aerial
// establishing shot (whatever the editor's current camera mode already
// shows — dollhouse cutaway or full exterior, this doesn't force either),
// then a walk through the floor plan's actual doors — entering through the
// main entrance, then from room to room through whichever door connects
// them, with a full 360° look-around once inside each room — then a
// closing return to the aerial view. Reuses the exact same spherical orbit
// model (theta/phi/radius/target) the manual orbit controls already use —
// Viewport3D just interpolates these same four values over time and calls
// its own updateCamera(), so there's no second camera system to keep in
// sync with the first; a "doorway" waypoint is nothing more than one more
// {theta,phi,radius,target} pose positioned at the door, so entering a
// room through it falls straight out of the existing transition easing
// between waypoints, no new interpolation logic needed.
//
// Door-aware routing only applies to rectangular rooms (room.gx/gy/gw/gh):
// a free-form (points) room's openings are keyed by edge_index rather than
// a named wall side, which would need real polygon-edge geometry to
// resolve door positions from — out of scope here, so those rooms (and any
// room with no door connecting it to one already visited) fall back to the
// simpler floor/position ordering and a direct room-center waypoint, same
// as before this door-routing was added. Multi-floor connections are not
// routed through doors at all (a floor change is a staircase, not a door,
// which this module doesn't model) — floors are still just visited in
// order, each with its own independent door traversal.
//
// Kept framework-free (plain {x,y,z} objects, no THREE.Vector3) so this
// is directly unit-testable without a DOM/WebGL context.

export const AERIAL_THETA = Math.PI / 4;
export const AERIAL_PHI = 0.9;
export const ROOM_PHI = 1.15; // moderate downward tilt -- avoids a purely horizontal view that's more likely to clip into a wall
export const EYE_HEIGHT = 1.6;
// Raised after user feedback that the first version's room shots felt too
// close to the walls: the old 0.6-1.4m range (0.35x the room's smaller
// dimension) hit its MAX clamp for almost any normal-sized room, so bigger
// rooms never got pulled back any further than a small one. 0.8-2.2m at
// 0.45x gives noticeably more breathing room for typical rooms while still
// keeping the horizontal orbit offset (radius * sin(ROOM_PHI) ~= 0.91x
// radius) safely inside even a small ~1.5m closet.
export const ROOM_RADIUS_MIN = 0.8;
export const ROOM_RADIUS_MAX = 2.2;
export const AERIAL_PAN_RADIANS = 0.25;
// Transition duration between waypoints is no longer a flat constant (see
// transitionDurationMs below) -- a fixed 2200ms made the opening aerial
// shot's long haul down to the entrance door look like a sudden teleport
// (the exact same duration as a short room-to-room hop through a nearby
// door), which user feedback described as the camera not entering the
// door "calmly". MIN/MAX bound how short or long any single transition
// can be regardless of distance.
export const MIN_TRANSITION_MS = 1200;
export const MAX_TRANSITION_MS = 4500;
const TRANSITION_MS_PER_METER = 220;
// A full 2*PI spin happens over this dwell (see computeWalkthroughWaypoints'
// room waypoints below) -- when the door-routing rework replaced the old
// partial look-around (a much smaller sweep) with a full rotation, this
// constant wasn't raised to match, so the same room's spin suddenly ran
// ~9x faster than before (2*PI over 3200ms vs. the old 0.7 rad over the
// same 3200ms) -- user feedback: "the video is very fast". 6000ms gives a
// full turn at 60°/s, a calm, deliberate "look around the room" pace
// rather than a spinning-top blur.
export const ROOM_DWELL_MS = 6000;
export const AERIAL_DWELL_MS = 3000;
// A brief pause standing at a doorway before the camera moves on in to the
// room's own 360° spin -- long enough to read as "walking through the
// door", short enough not to feel like a second full stop.
export const DOORWAY_DWELL_MS = 700;
// Two rooms' door openings within this distance (meters) are treated as
// the same physical doorway shared between them.
const DOOR_MATCH_EPS = 0.3;

// How far past the doorway's own (x,z) position the camera actually stands,
// pulled back toward the room center. build3d.js builds an actual door-leaf
// mesh centered on that exact point (WALL_T=0.15m wall, a 0.05m-deep door
// box) — placing the camera precisely there, as an earlier version of
// doorwayWaypoint did, puts it inside or immediately against that geometry,
// well within the camera's own 0.1 near-clipping plane. With nothing solid
// left in front of the near plane to render, the whole frame shows nothing
// but the scene's background color -- a flat, motionless blank/white
// screen for as long as the camera dwells (or passes close) there. This
// margin needs to clear WALL_T/2 + the door box's own half-depth + the near
// plane, which only adds up to about 0.2m -- 0.6m is a deliberately
// generous multiple of that, not a tight minimum, while still reading as
// "just stepped through the door" rather than "already at the room center".
const DOORWAY_INSET_M = 0.6;

function roomSortKey(room) {
  return [room.floor ?? 0, room.gy, room.gx];
}

// A room's own bounding box is always valid (gx/gy/gw/gh), even for a
// free-form (points) room -- same convention build3d.js's roomArea
// comment documents.
function roomCenterWorld(room, center) {
  return {
    x: room.gx + room.gw / 2 - center.x,
    z: room.gy + room.gh / 2 - center.z,
  };
}

// Clamped so a tiny room (a closet) doesn't place the camera's orbit
// point outside its own walls, and a large room doesn't put it
// uncomfortably close to one wall for no reason.
function roomRadius(room) {
  const smaller = Math.min(room.gw, room.gh);
  return Math.min(ROOM_RADIUS_MAX, Math.max(ROOM_RADIUS_MIN, smaller * 0.45));
}

// World (x,z) of every door opening on a rectangular room's four walls --
// same axis/origin convention build3d.js's own per-room wall builder uses
// (WALL_SIDES: top/bottom run along x at a fixed z, left/right run along z
// at a fixed x), so this lines up with where the door actually renders.
function roomDoorWorldPositions(room, center) {
  if (room.points || !room.openings) return [];
  const x0 = room.gx - center.x, x1 = room.gx + room.gw - center.x;
  const z0 = room.gy - center.z, z1 = room.gy + room.gh - center.z;
  return room.openings
    .filter((o) => o.kind === 'door')
    .map((o) => {
      const mid = o.start + o.width / 2;
      if (o.wall === 'top') return { x: x0 + mid, z: z0 };
      if (o.wall === 'bottom') return { x: x0 + mid, z: z1 };
      if (o.wall === 'left') return { x: x0, z: z0 + mid };
      if (o.wall === 'right') return { x: x1, z: z0 + mid };
      return null;
    })
    .filter(Boolean);
}

// Finds which pairs of rooms share a doorway (their door openings land on
// nearly the same world point -- each side of a shared wall independently
// carries its own opening entry) and which doors have no match on any
// other room on the same floor, i.e. open to the outside. Only rooms on
// the same floor are ever matched -- a floor change is a staircase, not a
// door.
function buildDoorGraph(rooms, center) {
  const doorsByRoom = rooms.map((room) => roomDoorWorldPositions(room, center));
  const edgeKeys = new Set();
  const edges = []; // {a: roomIndex, b: roomIndex, pos}
  const exteriorDoors = []; // {roomIndex, pos}

  rooms.forEach((room, i) => {
    doorsByRoom[i].forEach((pos) => {
      let matched = false;
      rooms.forEach((other, j) => {
        if (j === i || (other.floor ?? 0) !== (room.floor ?? 0)) return;
        const hit = doorsByRoom[j].some((p2) => Math.hypot(p2.x - pos.x, p2.z - pos.z) < DOOR_MATCH_EPS);
        if (!hit) return;
        matched = true;
        const key = i < j ? i + ':' + j : j + ':' + i;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({ a: i, b: j, pos });
        }
      });
      if (!matched) exteriorDoors.push({ roomIndex: i, pos });
    });
  });

  return { edges, exteriorDoors };
}

// theta such that a camera offset from `target` by this angle (at a fixed
// phi) sits at `awayPoint`'s horizontal position -- used to place the
// camera exactly at a door (awayPoint) while it looks toward the room's
// own center (target), matching updateCamera's
// x = target.x + radius*sin(phi)*sin(theta), z = target.z + radius*sin(phi)*cos(theta).
function thetaTowards(target, awayPoint) {
  return Math.atan2(awayPoint.x - target.x, awayPoint.z - target.z);
}

// A waypoint that puts the camera exactly at a door's world position,
// looking toward the room it opens into -- radius/theta are derived from
// the door's actual offset from the room's center (divided by sin(phi) so
// the horizontal component comes out exact; see thetaTowards above), not
// an arbitrary constant, so the camera genuinely stands in the doorway
// rather than just facing its rough direction.
function doorwayWaypoint(doorPos, roomTarget) {
  const dx = doorPos.x - roomTarget.x, dz = doorPos.z - roomTarget.z;
  const horizontalDist = Math.hypot(dx, dz);
  // See DOORWAY_INSET_M above -- stand this far inside the doorway rather
  // than exactly on the door's own (x,z) position, clamped so a tiny room
  // (where the inset would overshoot past the center) still gets a sane
  // minimum radius instead of inverting through the target.
  const insetDist = Math.max(0, horizontalDist - DOORWAY_INSET_M);
  const radius = insetDist > 0.01 ? insetDist / Math.sin(ROOM_PHI) : ROOM_RADIUS_MIN;
  return {
    theta: thetaTowards(roomTarget, doorPos), phi: ROOM_PHI, radius,
    target: roomTarget, dwellMs: DOORWAY_DWELL_MS, panRadians: 0,
  };
}

// Walk order through a single floor's rooms: starting from the room with
// the chosen entrance door, depth-first through the door graph so
// consecutive rooms in the path are the ones an actual door connects (an
// entire wing gets walked before backtracking, the way a person touring
// the place would). Any room this floor's door graph never reaches (no
// door, or a door that doesn't line up with any other opening) is appended
// afterward in the original floor/position order -- still visited, just
// without a doorway transition into it.
function orderFloorRoomsByDoors(floorRooms, allRooms, startRoomObj, center) {
  const { edges } = buildDoorGraph(allRooms, center);
  const indexOf = new Map(allRooms.map((r, i) => [r, i]));
  const floorIndexSet = new Set(floorRooms.map((r) => indexOf.get(r)));
  const adjacency = new Map(); // roomIndex -> [{neighborIndex, pos}]
  edges.forEach(({ a, b, pos }) => {
    if (!floorIndexSet.has(a) || !floorIndexSet.has(b)) return;
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a).push({ neighbor: b, pos });
    adjacency.get(b).push({ neighbor: a, pos });
  });

  const startIndex = startRoomObj ? indexOf.get(startRoomObj) : indexOf.get(floorRooms[0]);
  const visited = new Set();
  const path = []; // {room, doorPos} -- doorPos is the door used to ENTER this room, null for the first

  function dfs(roomIndex, doorPos) {
    if (visited.has(roomIndex)) return;
    visited.add(roomIndex);
    path.push({ room: allRooms[roomIndex], doorPos });
    const neighbors = (adjacency.get(roomIndex) || []).slice().sort((n1, n2) => n1.neighbor - n2.neighbor);
    neighbors.forEach(({ neighbor, pos }) => dfs(neighbor, pos));
  }

  if (startIndex != null) dfs(startIndex, null);

  const leftover = [...floorRooms].sort((a, b) => {
    const ka = roomSortKey(a), kb = roomSortKey(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return 0;
  });
  leftover.forEach((room) => {
    const idx = indexOf.get(room);
    if (!visited.has(idx)) { visited.add(idx); path.push({ room, doorPos: null }); }
  });

  return path;
}

/**
 * @param {object[]} rooms
 * @param {number} wallHeight
 * @param {number} floorGap
 * @param {{x:number,z:number}} center
 * @param {number} defaultRadius
 * @param {number} defaultTargetY
 * @returns {{theta:number, phi:number, radius:number, target:{x:number,y:number,z:number}, dwellMs:number, panRadians:number}[]}
 */
export function computeWalkthroughWaypoints(rooms, wallHeight, floorGap, center, defaultRadius, defaultTargetY) {
  const aerial = {
    kind: 'aerial',
    theta: AERIAL_THETA, phi: AERIAL_PHI, radius: defaultRadius,
    target: { x: 0, y: defaultTargetY, z: 0 },
    dwellMs: AERIAL_DWELL_MS, panRadians: AERIAL_PAN_RADIANS,
  };

  if (!rooms || !rooms.length) return [aerial, { ...aerial, panRadians: -AERIAL_PAN_RADIANS }];

  const topFloor = Math.max(0, ...rooms.map((r) => r.floor ?? 0));
  const floorBaseYMap = computeFloorBaseYMap(rooms, wallHeight, topFloor, floorGap);
  const { exteriorDoors } = buildDoorGraph(rooms, center);
  const floors = [...new Set(rooms.map((r) => r.floor ?? 0))].sort((a, b) => a - b);

  // The main entrance: the first exterior door found on the lowest floor
  // that's present, by a stable (floor, gy, gx) room order -- there's no
  // flag in the data for "this is the front door", so this is a
  // deterministic guess, not true detection.
  const groundFloor = floors[0];
  const groundFloorRoomsSorted = rooms
    .filter((r) => (r.floor ?? 0) === groundFloor)
    .sort((a, b) => {
      const ka = roomSortKey(a), kb = roomSortKey(b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return 0;
    });
  let mainEntrance = null; // {room, doorPos}
  for (const room of groundFloorRoomsSorted) {
    const match = exteriorDoors.find((d) => rooms[d.roomIndex] === room);
    if (match) { mainEntrance = { room, doorPos: match.pos }; break; }
  }

  // Resolve the full visiting order across all floors first, so every
  // waypoint can be tagged with its 1-based position out of the true total
  // room count -- needed for an accurate "Room N of M" progress readout,
  // since a door-connected room produces two waypoints (doorway + spin)
  // while a fallback room produces only one.
  const path = [];
  floors.forEach((floorNum) => {
    const floorRooms = rooms.filter((r) => (r.floor ?? 0) === floorNum);
    const startRoom = floorNum === groundFloor && mainEntrance ? mainEntrance.room : floorRooms[0];
    path.push(...orderFloorRoomsByDoors(floorRooms, rooms, startRoom, center));
  });
  const roomTotal = path.length;

  const roomWaypoints = [];
  path.forEach(({ room, doorPos: pathDoorPos }, i) => {
    const roomNumber = i + 1;
    const { x, z } = roomCenterWorld(room, center);
    const floorBaseY = floorBaseYMap.get(room.floor ?? 0) ?? 0;
    const target = { x, y: floorBaseY + EYE_HEIGHT, z };

    // The very first room overall enters through the chosen main entrance
    // (if one was found) rather than whatever the floor's own DFS start
    // would otherwise carry (none -- it's the start of the path, so
    // pathDoorPos is always null for it).
    const effectiveDoorPos = i === 0 && mainEntrance && room === mainEntrance.room
      ? mainEntrance.doorPos
      : pathDoorPos;

    if (effectiveDoorPos) {
      const doorway = doorwayWaypoint(effectiveDoorPos, target);
      roomWaypoints.push({ ...doorway, kind: 'doorway', roomNumber, roomTotal });
      roomWaypoints.push({
        kind: 'room', roomNumber, roomTotal,
        theta: doorway.theta, phi: ROOM_PHI, radius: roomRadius(room),
        target, dwellMs: ROOM_DWELL_MS, panRadians: 2 * Math.PI,
      });
    } else {
      roomWaypoints.push({
        kind: 'room', roomNumber, roomTotal,
        theta: AERIAL_THETA + roomNumber * 0.9, phi: ROOM_PHI, radius: roomRadius(room),
        target, dwellMs: ROOM_DWELL_MS, panRadians: 2 * Math.PI,
      });
    }
  });

  return [aerial, ...roomWaypoints, { ...aerial, theta: AERIAL_THETA + (roomTotal + 1) * 0.9, panRadians: -AERIAL_PAN_RADIANS }];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// How long the transition INTO `wp` (coming from `prev`) should take,
// scaled to how far the camera actually has to travel -- a short
// room-to-room hop through a nearby door stays swift, while a long haul
// (the opening aerial shot down to the entrance, or back up to the
// closing aerial shot) takes proportionally longer, reading as an actual
// eased flight rather than a snap to the next pose.
function transitionDurationMs(prev, wp) {
  const dx = wp.target.x - prev.target.x;
  const dy = wp.target.y - prev.target.y;
  const dz = wp.target.z - prev.target.z;
  const targetDistance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const radiusDistance = Math.abs(wp.radius - prev.radius);
  const distance = targetDistance + radiusDistance;
  return Math.min(MAX_TRANSITION_MS, Math.max(MIN_TRANSITION_MS, distance * TRANSITION_MS_PER_METER));
}

// Total scripted duration: transition INTO each waypoint (skipped for the
// very first one, which starts there immediately) plus that waypoint's
// own dwell (during which theta sweeps by panRadians for a slow look-around).
export function totalWalkthroughMs(waypoints) {
  return waypoints.reduce((sum, wp, i) => sum + (i === 0 ? 0 : transitionDurationMs(waypoints[i - 1], wp)) + wp.dwellMs, 0);
}

// Given elapsed time since the recording started, returns the orbit
// state to apply right now, plus which waypoint index is current (for a
// "room N of M" progress readout) -- pure function of elapsedMs, so a
// caller can drive it from any clock (a real rAF loop, or a test's own
// fake one) without this module needing to know about timers at all.
export function interpolateOrbit(waypoints, elapsedMs) {
  let t = elapsedMs;
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    const prev = waypoints[Math.max(0, i - 1)];
    const segTransition = i === 0 ? 0 : transitionDurationMs(prev, wp);
    const segTotal = segTransition + wp.dwellMs;
    if (t < segTotal || i === waypoints.length - 1) {
      if (t < segTransition) {
        const p = easeInOut(t / segTransition);
        return {
          index: i,
          theta: lerp(prev.theta, wp.theta, p),
          phi: lerp(prev.phi, wp.phi, p),
          radius: lerp(prev.radius, wp.radius, p),
          target: {
            x: lerp(prev.target.x, wp.target.x, p),
            y: lerp(prev.target.y, wp.target.y, p),
            z: lerp(prev.target.z, wp.target.z, p),
          },
        };
      }
      const dwellT = Math.min(1, (t - segTransition) / wp.dwellMs);
      return {
        index: i,
        theta: wp.theta + wp.panRadians * dwellT,
        phi: wp.phi, radius: wp.radius, target: wp.target,
      };
    }
    t -= segTotal;
  }
  // Past the end -- hold the final waypoint's resting state.
  const last = waypoints[waypoints.length - 1];
  return { index: waypoints.length - 1, theta: last.theta + last.panRadians, phi: last.phi, radius: last.radius, target: last.target };
}
