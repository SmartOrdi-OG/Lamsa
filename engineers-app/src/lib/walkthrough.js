import { computeFloorBaseYMap } from './build3d.js';

// Automated camera path for a recorded video walkthrough: an aerial
// establishing shot (whatever the editor's current camera mode already
// shows — dollhouse cutaway or full exterior, this doesn't force either),
// then one stop inside each room in a simple floor-by-floor, top-to-left
// reading order (no real pathfinding through doors — a straightforward,
// predictable traversal that's good enough for a short walkthrough video
// without needing a much bigger "navigate the actual floor plan" feature),
// then a closing return to the aerial view. Reuses the exact same
// spherical orbit model (theta/phi/radius/target) the manual orbit
// controls already use — Viewport3D just interpolates these same four
// values over time and calls its own updateCamera(), so there's no
// second camera system to keep in sync with the first.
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
// Also slowed down (same feedback: "a bit fast") -- these are radians of
// theta swept over the dwell, so the actual angular speed is this divided
// by ROOM_DWELL_MS/AERIAL_DWELL_MS below; both were cut by roughly 40-45%.
export const ROOM_PAN_RADIANS = 0.7; // how far theta sweeps during a room's dwell, for a slow "look around" effect
export const AERIAL_PAN_RADIANS = 0.25;
export const TRANSITION_MS = 2200;
export const ROOM_DWELL_MS = 3200;
export const AERIAL_DWELL_MS = 3000;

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
    theta: AERIAL_THETA, phi: AERIAL_PHI, radius: defaultRadius,
    target: { x: 0, y: defaultTargetY, z: 0 },
    dwellMs: AERIAL_DWELL_MS, panRadians: AERIAL_PAN_RADIANS,
  };

  if (!rooms || !rooms.length) return [aerial, { ...aerial, panRadians: -AERIAL_PAN_RADIANS }];

  const topFloor = Math.max(0, ...rooms.map((r) => r.floor ?? 0));
  const floorBaseYMap = computeFloorBaseYMap(rooms, wallHeight, topFloor, floorGap);
  const ordered = [...rooms].sort((a, b) => {
    const ka = roomSortKey(a), kb = roomSortKey(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return 0;
  });

  let theta = AERIAL_THETA;
  const roomWaypoints = ordered.map((room) => {
    const { x, z } = roomCenterWorld(room, center);
    const floorBaseY = floorBaseYMap.get(room.floor ?? 0) ?? 0;
    theta += 0.9; // a different viewing angle per room, not a frozen repeat
    return {
      theta, phi: ROOM_PHI, radius: roomRadius(room),
      target: { x, y: floorBaseY + EYE_HEIGHT, z },
      dwellMs: ROOM_DWELL_MS, panRadians: ROOM_PAN_RADIANS,
    };
  });

  return [aerial, ...roomWaypoints, { ...aerial, theta: theta + 0.9, panRadians: -AERIAL_PAN_RADIANS }];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Total scripted duration: transition INTO each waypoint (skipped for the
// very first one, which starts there immediately) plus that waypoint's
// own dwell (during which theta sweeps by panRadians for a slow look-around).
export function totalWalkthroughMs(waypoints, transitionMs = TRANSITION_MS) {
  return waypoints.reduce((sum, wp, i) => sum + (i === 0 ? 0 : transitionMs) + wp.dwellMs, 0);
}

// Given elapsed time since the recording started, returns the orbit
// state to apply right now, plus which waypoint index is current (for a
// "room N of M" progress readout) -- pure function of elapsedMs, so a
// caller can drive it from any clock (a real rAF loop, or a test's own
// fake one) without this module needing to know about timers at all.
export function interpolateOrbit(waypoints, elapsedMs, transitionMs = TRANSITION_MS) {
  let t = elapsedMs;
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    const segTransition = i === 0 ? 0 : transitionMs;
    const segTotal = segTransition + wp.dwellMs;
    if (t < segTotal || i === waypoints.length - 1) {
      const prev = waypoints[Math.max(0, i - 1)];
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
