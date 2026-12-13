import { useReducer, useMemo, useCallback, useRef, useState } from 'react';

// The data model lives here as plain objects, matching the shape the
// ported lib/build3d.js + lib/planGeometry.js already expect (see
// lib/types.js's Room/Opening/FurnitureItem/Stair JSDoc typedefs) — this is
// the denormalized per-project blob the backend (api/me.js's
// view=engineer / action=engineer_save) stores and returns as-is.
//
// Deliberately NOT modeled after architect-studio-360's ArchitectStudio.jsx
// (which interleaved this data model with React state updates AND
// Supabase persistence in ~30 handler functions). Here, the model is a
// plain reducer with pure action creators; persistence is a separate,
// explicit save step the UI triggers (see api/client.js's saveProject),
// never implicit inside a setter.

let idCounter = 0;
export function nextId(prefix) {
  idCounter += 1;
  return prefix + '_' + Date.now().toString(36) + '_' + idCounter;
}

// Legacy (pre-multi-building) projects have no project.buildings array at
// all — every room/stair/column/wall in them implicitly belongs to this
// one synthetic building, so filtering/offset code always has an id to
// resolve a missing `building` field to.
export const DEFAULT_BUILDING_ID = 'b0';

// Standard "comfortable" ceiling height per common building codes
// (IBC/IRC's habitable-room minimum is 2.13 m; 2.7 m is the usual
// residential default above that minimum) — editable per project.
export const DEFAULT_WALL_HEIGHT = 2.7;
export const DEFAULT_WALL_COLOR = '#e8e2d8';
export const DEFAULT_WALL_MATERIAL = 'plaster';

export function createEmptyProject(name) {
  return {
    project: {
      id: null,
      name: name || 'Untitled Project',
      wall_height: DEFAULT_WALL_HEIGHT,
      wall_color: DEFAULT_WALL_COLOR,
      wall_material: DEFAULT_WALL_MATERIAL
    },
    rooms: [],
    stairs: [], // Phase 1 is single-floor; kept for shape-compatibility with build3d.js.
    columns: [],
    walls: []
  };
}

export function createRectRoom({ name, gx, gy, gw, gh, color, floor = 0, building, room_type = 'other' }) {
  return {
    id: nextId('room'),
    name: name || 'Room',
    room_type,
    gx, gy, gw, gh,
    color: color || '#cfd6cf',
    floor,
    building,
    has_roof: true,
    roof_type: 'flat',
    openings: [],
    furniture: []
  };
}

// Free-form room: gx/gy/gw/gh stays a valid bounding box (computed here from
// `points`) even though it's not used to draw the shape itself — build3d.js
// and planGeometry.js both rely on that bounding box staying accurate for
// centering/grid math, see lib/build3d.js's roomArea comment.
export function createPolygonRoom({ name, points, color, floor = 0, building, room_type = 'other' }) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const gx = Math.min(...xs), gy = Math.min(...ys);
  const gw = Math.max(...xs) - gx, gh = Math.max(...ys) - gy;
  return {
    id: nextId('room'),
    name: name || 'Room',
    room_type,
    points, gx, gy, gw, gh,
    color: color || '#cfd6cf',
    floor,
    building,
    has_roof: true,
    roof_type: 'flat',
    openings: [],
    furniture: []
  };
}

export function createStair({ floor = 0, building, x, y, rotation = 0 }) {
  return { id: nextId('stair'), floor, building, x, y, rotation };
}

export function createColumn({ floor = 0, building, x, y }) {
  return { id: nextId('column'), floor, building, x, y };
}

// A standalone wall segment — not a room's own edge (those are implicit in
// rooms' gx/gy/gw/gh or points), just a freestanding line a user draws
// directly: a garden/boundary wall, an interior partition that doesn't
// close into a full room, an extension of an existing wall, etc. Carries
// its own openings array (mirrors a room's `openings`) — doors/windows on
// a standalone wall aren't tied to any room.
export function createWall({ x1, y1, x2, y2, floor = 0, building, color, material, height }) {
  return { id: nextId('wall'), floor, building, x1, y1, x2, y2, color, material, height, openings: [] };
}

function createOpening(kind, wall, edgeIndex, position) {
  const o = { id: nextId(kind), kind, position };
  if (edgeIndex != null) o.edge_index = edgeIndex;
  else o.wall = wall;
  return o;
}

function reducer(state, action) {
  switch (action.type) {
    case 'SET_PROJECT': {
      return action.project;
    }
    case 'SET_META': {
      return { ...state, project: { ...state.project, ...action.patch } };
    }
    case 'ADD_ROOM': {
      return { ...state, rooms: [...state.rooms, action.room] };
    }
    case 'UPDATE_ROOM': {
      return {
        ...state,
        rooms: state.rooms.map((r) => (r.id === action.roomId ? { ...r, ...action.patch } : r))
      };
    }
    case 'REMOVE_ROOM': {
      return { ...state, rooms: state.rooms.filter((r) => r.id !== action.roomId) };
    }
    case 'ADD_OPENING': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId
            ? { ...r, openings: [...r.openings, createOpening(action.kind, action.wall, action.edgeIndex, action.position)] }
            : r
        )
      };
    }
    case 'MOVE_OPENING': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId
            ? {
                ...r,
                openings: r.openings.map((o) =>
                  o.id === action.openingId ? { ...o, wall: action.wall, position: action.position } : o
                )
              }
            : r
        )
      };
    }
    case 'REMOVE_OPENING': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId ? { ...r, openings: r.openings.filter((o) => o.id !== action.openingId) } : r
        )
      };
    }
    case 'UPDATE_OPENING': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId
            ? { ...r, openings: r.openings.map((o) => (o.id === action.openingId ? { ...o, ...action.patch } : o)) }
            : r
        )
      };
    }
    case 'ADD_FURNITURE': {
      const item = { id: nextId('furn'), kind: action.kind, x: action.x, y: action.y, rotation: 0 };
      return {
        ...state,
        rooms: state.rooms.map((r) => (r.id === action.roomId ? { ...r, furniture: [...r.furniture, item] } : r))
      };
    }
    case 'MOVE_FURNITURE': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId
            ? {
                ...r,
                furniture: r.furniture.map((f) =>
                  f.id === action.furnitureId ? { ...f, x: action.x, y: action.y, rotation: action.rotation ?? f.rotation } : f
                )
              }
            : r
        )
      };
    }
    case 'REMOVE_FURNITURE': {
      return {
        ...state,
        rooms: state.rooms.map((r) =>
          r.id === action.roomId ? { ...r, furniture: r.furniture.filter((f) => f.id !== action.furnitureId) } : r
        )
      };
    }
    case 'ADD_STAIR': {
      return { ...state, stairs: [...state.stairs, action.stair] };
    }
    case 'MOVE_STAIR': {
      return {
        ...state,
        stairs: state.stairs.map((s) =>
          s.id === action.stairId ? { ...s, x: action.x, y: action.y, rotation: action.rotation ?? s.rotation } : s
        )
      };
    }
    case 'UPDATE_STAIR': {
      return {
        ...state,
        stairs: state.stairs.map((s) => (s.id === action.stairId ? { ...s, ...action.patch } : s))
      };
    }
    case 'REMOVE_STAIR': {
      return { ...state, stairs: state.stairs.filter((s) => s.id !== action.stairId) };
    }
    case 'ADD_COLUMN': {
      return { ...state, columns: [...(state.columns || []), action.column] };
    }
    case 'MOVE_COLUMN': {
      return {
        ...state,
        columns: (state.columns || []).map((c) => (c.id === action.columnId ? { ...c, x: action.x, y: action.y } : c))
      };
    }
    case 'REMOVE_COLUMN': {
      return { ...state, columns: (state.columns || []).filter((c) => c.id !== action.columnId) };
    }
    case 'ADD_WALL': {
      return { ...state, walls: [...(state.walls || []), action.wall] };
    }
    case 'MOVE_WALL': {
      return {
        ...state,
        walls: (state.walls || []).map((w) =>
          w.id === action.wallId ? { ...w, x1: action.x1, y1: action.y1, x2: action.x2, y2: action.y2 } : w
        )
      };
    }
    case 'REMOVE_WALL': {
      return { ...state, walls: (state.walls || []).filter((w) => w.id !== action.wallId) };
    }
    case 'ADD_WALL_OPENING': {
      return {
        ...state,
        walls: (state.walls || []).map((w) =>
          w.id === action.wallId
            ? { ...w, openings: [...(w.openings || []), createOpening(action.kind, undefined, undefined, action.position)] }
            : w
        )
      };
    }
    case 'REMOVE_WALL_OPENING': {
      return {
        ...state,
        walls: (state.walls || []).map((w) =>
          w.id === action.wallId ? { ...w, openings: (w.openings || []).filter((o) => o.id !== action.openingId) } : w
        )
      };
    }
    case 'UPDATE_WALL_OPENING': {
      return {
        ...state,
        walls: (state.walls || []).map((w) =>
          w.id === action.wallId
            ? { ...w, openings: (w.openings || []).map((o) => (o.id === action.openingId ? { ...o, ...action.patch } : o)) }
            : w
        )
      };
    }
    default:
      return state;
  }
}

// Drag gestures (moving/resizing a room, dragging a wall/stair/column/
// opening) dispatch dozens of MOVE_*/UPDATE_ROOM actions per second, one per
// pointermove — recording undo history on every single one of those would
// make Undo nearly useless (one click would barely move anything back).
// Instead, these "continuous" action types are coalesced: a history entry
// is only pushed for the FIRST action of a given (type, entity) pair within
// COALESCE_MS of the previous one, so one whole drag gesture = one Undo
// step. Every other action type (add/delete/rename/commit-on-blur) always
// gets its own step.
const CONTINUOUS_ACTION_KEYS = {
  UPDATE_ROOM: 'roomId',
  MOVE_OPENING: 'roomId',
  MOVE_FURNITURE: 'roomId',
  MOVE_STAIR: 'stairId',
  MOVE_COLUMN: 'columnId',
  MOVE_WALL: 'wallId'
};
const COALESCE_MS = 800;
const HISTORY_LIMIT = 100;

export function useProjectStore(initialProject) {
  const [state, dispatch] = useReducer(reducer, initialProject || createEmptyProject());
  const past = useRef([]);
  const future = useRef([]);
  const lastCoalesceKey = useRef(null);
  const lastCoalesceAt = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  // past/future live in refs (not state) so a drag's many coalesced
  // dispatches don't themselves trigger extra renders — this counter just
  // forces Undo/Redo's disabled state to update after a push/pop.
  const [, setHistoryTick] = useState(0);

  const trackedDispatch = useCallback((action) => {
    const entityField = CONTINUOUS_ACTION_KEYS[action.type];
    const key = entityField ? action.type + ':' + action[entityField] : null;
    const now = Date.now();
    const isCoalescedContinuation =
      key && key === lastCoalesceKey.current && now - lastCoalesceAt.current < COALESCE_MS;

    if (!isCoalescedContinuation) {
      past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), stateRef.current];
      future.current = [];
    }
    lastCoalesceKey.current = key;
    lastCoalesceAt.current = now;
    dispatch(action);
    setHistoryTick((n) => n + 1);
  }, []);

  const undo = useCallback(() => {
    if (!past.current.length) return;
    const previous = past.current[past.current.length - 1];
    past.current = past.current.slice(0, -1);
    future.current = [...future.current, stateRef.current];
    lastCoalesceKey.current = null;
    dispatch({ type: 'SET_PROJECT', project: previous });
    setHistoryTick((n) => n + 1);
  }, []);

  const redo = useCallback(() => {
    if (!future.current.length) return;
    const next = future.current[future.current.length - 1];
    future.current = future.current.slice(0, -1);
    past.current = [...past.current, stateRef.current];
    lastCoalesceKey.current = null;
    dispatch({ type: 'SET_PROJECT', project: next });
    setHistoryTick((n) => n + 1);
  }, []);

  const actions = useMemo(
    () => ({
      setProject: (project) => trackedDispatch({ type: 'SET_PROJECT', project }),
      setMeta: (patch) => trackedDispatch({ type: 'SET_META', patch }),
      addRoom: (room) => trackedDispatch({ type: 'ADD_ROOM', room }),
      updateRoom: (roomId, patch) => trackedDispatch({ type: 'UPDATE_ROOM', roomId, patch }),
      removeRoom: (roomId) => trackedDispatch({ type: 'REMOVE_ROOM', roomId }),
      addOpening: (roomId, kind, wall, edgeIndex, position) =>
        trackedDispatch({ type: 'ADD_OPENING', roomId, kind, wall, edgeIndex, position }),
      moveOpening: (roomId, openingId, wall, position) =>
        trackedDispatch({ type: 'MOVE_OPENING', roomId, openingId, wall, position }),
      removeOpening: (roomId, openingId) => trackedDispatch({ type: 'REMOVE_OPENING', roomId, openingId }),
      updateOpening: (roomId, openingId, patch) => trackedDispatch({ type: 'UPDATE_OPENING', roomId, openingId, patch }),
      addFurniture: (roomId, kind, x, y) => trackedDispatch({ type: 'ADD_FURNITURE', roomId, kind, x, y }),
      moveFurniture: (roomId, furnitureId, x, y, rotation) =>
        trackedDispatch({ type: 'MOVE_FURNITURE', roomId, furnitureId, x, y, rotation }),
      removeFurniture: (roomId, furnitureId) => trackedDispatch({ type: 'REMOVE_FURNITURE', roomId, furnitureId }),
      addStair: (stair) => trackedDispatch({ type: 'ADD_STAIR', stair }),
      moveStair: (stairId, x, y, rotation) => trackedDispatch({ type: 'MOVE_STAIR', stairId, x, y, rotation }),
      updateStair: (stairId, patch) => trackedDispatch({ type: 'UPDATE_STAIR', stairId, patch }),
      removeStair: (stairId) => trackedDispatch({ type: 'REMOVE_STAIR', stairId }),
      addColumn: (column) => trackedDispatch({ type: 'ADD_COLUMN', column }),
      moveColumn: (columnId, x, y) => trackedDispatch({ type: 'MOVE_COLUMN', columnId, x, y }),
      removeColumn: (columnId) => trackedDispatch({ type: 'REMOVE_COLUMN', columnId }),
      addWall: (wall) => trackedDispatch({ type: 'ADD_WALL', wall }),
      moveWall: (wallId, x1, y1, x2, y2) => trackedDispatch({ type: 'MOVE_WALL', wallId, x1, y1, x2, y2 }),
      removeWall: (wallId) => trackedDispatch({ type: 'REMOVE_WALL', wallId }),
      addWallOpening: (wallId, kind, position) => trackedDispatch({ type: 'ADD_WALL_OPENING', wallId, kind, position }),
      removeWallOpening: (wallId, openingId) => trackedDispatch({ type: 'REMOVE_WALL_OPENING', wallId, openingId }),
      updateWallOpening: (wallId, openingId, patch) => trackedDispatch({ type: 'UPDATE_WALL_OPENING', wallId, openingId, patch }),
      undo,
      redo
    }),
    [trackedDispatch, undo, redo]
  );

  const addRectRoom = useCallback(
    (opts) => {
      const room = createRectRoom(opts);
      actions.addRoom(room);
      return room;
    },
    [actions]
  );

  const addPolygonRoom = useCallback(
    (opts) => {
      const room = createPolygonRoom(opts);
      actions.addRoom(room);
      return room;
    },
    [actions]
  );

  return {
    project: state.project,
    rooms: state.rooms,
    stairs: state.stairs,
    columns: state.columns || [],
    walls: state.walls || [],
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    actions: { ...actions, addRectRoom, addPolygonRoom }
  };
}
