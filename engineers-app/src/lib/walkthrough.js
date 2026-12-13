// Automated camera path for a recorded video walkthrough: a single
// continuous aerial orbit, circling the whole building once from above.
//
// This replaces an earlier version that flew an aerial establishing shot,
// then walked room-to-room through the floor plan's actual doors with a
// 360° look-around in each one. User feedback: a recurring ~20s blank/
// frozen opening on real devices, which several rounds of investigation
// (MediaRecorder keyframe timing, then a duplicate render loop competing
// for GPU time) never fully resolved. Rather than keep chasing it, the
// user's own fix: don't film inside the house at all — just an aerial
// orbit. Staying at a fixed distance from the building the whole time also
// sidesteps anything specific to being close to interior geometry
// (doorways, tight room-radius orbits), whatever the remaining cause
// turns out to be.
//
// Reuses the exact same spherical orbit model (theta/phi/radius/target)
// the manual orbit controls already use — Viewport3D just interpolates
// these same four values over time and calls its own updateCamera(), so
// there's no second camera system to keep in sync with the first.

export const AERIAL_THETA = Math.PI / 4;
// A steep, near-overhead downward angle ("directly above the building" per
// user feedback -- the previous 0.9 rad/~52° read as an oblique drone shot,
// not a top-down one) rather than the shallower angle other aerial/dollhouse
// views in this app use. Kept just shy of 0 (straight down) rather than at
// it: phi=0 would put sin(phi)=0, collapsing the orbit's horizontal offset
// to nothing, so the camera would sit motionless for the whole recording
// instead of visibly circling -- the opposite of what a "full rotation"
// video needs.
export const AERIAL_PHI = 0.35;
// One full 360° turn over this duration -- ~22.5°/s, a slow, calm
// drone-style circuit rather than a dizzying spin.
export const AERIAL_ORBIT_MS = 16000;

/**
 * @param {number} radius
 * @param {number} targetY
 * @returns {{theta:number, phi:number, radius:number, target:{x:number,y:number,z:number}}}
 */
export function computeAerialOrbitPose(radius, targetY) {
  return { theta: AERIAL_THETA, phi: AERIAL_PHI, radius, target: { x: 0, y: targetY, z: 0 } };
}

// Given elapsed time since the recording started, returns the orbit state
// to apply right now -- theta sweeps a full 2*PI over AERIAL_ORBIT_MS while
// phi/radius/target stay fixed, so the camera circles the building exactly
// once at a constant height and distance. Clamped to the final pose past
// the end rather than wrapping, since the caller stops recording at
// AERIAL_ORBIT_MS anyway.
export function interpolateAerialOrbit(pose, elapsedMs) {
  const t = Math.min(1, Math.max(0, elapsedMs / AERIAL_ORBIT_MS));
  return { theta: pose.theta + 2 * Math.PI * t, phi: pose.phi, radius: pose.radius, target: pose.target };
}
