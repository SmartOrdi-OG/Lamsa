import { useEffect, useRef, useState } from 'react';
import {
  PPM, snap, clientToPlanMeters, hitTestWalls, hitTestOpenings, openingMarkPoints,
  wallOpeningMarkPoints, drawRoomDimensions, drawDoorSwing, drawWallDoorSwing, pointInPolygon,
  hitTestStairs, hitTestGridForStair, floorToFloorHeight, stairEffectiveFootprint, drawStairSymbol
} from '../lib/planGeometry.js';
import { DOOR_W, WIN_W, WALL_T, stairFootprint, COLUMN_SIZE, foundationFootprint, FOUNDATION_OVERHANG, resolveOpeningWidth } from '../lib/build3d.js';
import { getRoomType } from '../lib/roomTypes.js';

// A fixed meters-based hit tolerance shrinks to almost nothing in actual
// screen pixels once the canvas is scaled down to fit a phone-width
// container (see PlanEditor2D's canvas style) — a 0.35m target that's a
// comfortable 11px at full desktop resolution becomes ~6px on a phone,
// which is well under a fingertip and made closing a polygon or grabbing
// a column nearly impossible by touch. TOUCH_TOLERANCE_PX is a constant
// *screen*-pixel target instead, converted to meters against the canvas's
// actual displayed size at hit-test time, so it stays a real fingertip's
// worth of target on any device/zoom level.
const TOUCH_TOLERANCE_PX = 24;

// Phase 1 scope was rectangular rooms on a single floor. Phase 2 adds
// multi-floor editing (one floor shown/edited at a time, via `activeFloor`),
// free-form polygon rooms (click-to-add-vertices), and stairs — all three
// reuse geometry/hit-testing already ported into lib/planGeometry.js and
// lib/build3d.js (this file never had to invent new math for them).
const MIN_ROOM_SIZE = 1.5;
const MIN_WALL_LENGTH = 0.3;
const ROOM_COLORS = ['#cfd6cf', '#d8cfc2', '#c9d3df', '#dccfd6', '#cfd8d3'];

// Same usable-size floor as a rectangular room (MIN_ROOM_SIZE is a side
// length, this is a diameter), as a radius.
const MIN_CIRCLE_RADIUS = MIN_ROOM_SIZE / 2;

// A circular room is stored exactly like a free-form polygon room (same
// `points` array, via onAddPolygonRoom/createPolygonRoom) — it's a regular
// polygon with enough sides to read as round in the plan, 3D view, and
// DXF/IFC export, none of which needed any new code to handle it. This is
// a deliberate approximation (no true arc/circle entity anywhere in the
// data model), the same tradeoff real BIM tools make when tessellating a
// curved wall for rendering/export.
const CIRCLE_SEGMENTS = 24;

function circlePoints(cx, cy, radius) {
  const points = [];
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const angle = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    points.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  }
  return points;
}

export default function PlanEditor2D({
  rooms,       // ALL floors — height/stair calcs need the full list
  stairs,      // ALL floors
  columns = [], // ALL floors
  walls = [],  // ALL floors — standalone wall segments, not a room's own edges
  showFoundation = true,
  standard = 'irc',
  wallHeight,
  mode,
  activeFloor = 0,
  selectedRoomId,
  selectedOpening,
  selectedStairId,
  selectedColumnId,
  selectedWallId,
  onAddRoom,
  onAddPolygonRoom,
  onMoveRoom,
  onResizeRoom,
  onMovePolygonRoom,
  onSelectRoom,
  onAddOpening,
  onSelectOpening,
  onAddStair,
  onMoveStair,
  onSelectStair,
  onAddColumn,
  onMoveColumn,
  onSelectColumn,
  onAddWall,
  onMoveWall,
  onSelectWall,
  onAddWallOpening
}) {
  const canvasRef = useRef(null);
  const dragRef = useRef(null); // { kind: 'new-room'|'move'|'resize'|'move-polygon'|'move-stair'|'new-wall'|'move-wall'|'resize-wall-end', ... }
  const [polyPoints, setPolyPoints] = useState(null); // vertices being placed in 'polygon' mode
  const [cursor, setCursor] = useState(null);

  const floorRooms = rooms.filter((r) => (r.floor ?? 0) === activeFloor);
  const floorStairs = stairs.filter((s) => (s.floor ?? 0) === activeFloor);
  const floorColumns = columns.filter((c) => (c.floor ?? 0) === activeFloor);
  const floorWalls = walls.filter((w) => (w.floor ?? 0) === activeFloor);
  const floorToFloorH = floorToFloorHeight(rooms, activeFloor, wallHeight);

  // Auto-fit: the canvas used to always draw a fixed 20x16m grid regardless
  // of how small the actual design was, leaving most of the panel (and the
  // 3D view's counterpart, which already auto-fits via build3d.js's
  // computeCenter) looking mostly empty for a typical small/early-stage
  // project. gridW/gridH still has to work as the literal drawable canvas
  // bounds (new rooms/walls/stairs can't be placed past it — see the drag
  // clamping below), so this can't just shrink-wrap the current content: it
  // grows to fit anything larger than the old default, and always keeps a
  // GRID_MARGIN buffer past the farthest content so there's always room to
  // keep extending the design, not just view it.
  const GRID_MIN_W = 14, GRID_MIN_H = 10, GRID_MARGIN = 6;
  let contentMaxX = 0, contentMaxY = 0;
  floorRooms.forEach((r) => {
    if (r.points) {
      r.points.forEach((p) => { contentMaxX = Math.max(contentMaxX, p.x); contentMaxY = Math.max(contentMaxY, p.y); });
    } else {
      contentMaxX = Math.max(contentMaxX, r.gx + r.gw);
      contentMaxY = Math.max(contentMaxY, r.gy + r.gh);
    }
  });
  floorStairs.forEach((s) => { contentMaxX = Math.max(contentMaxX, s.x + 2); contentMaxY = Math.max(contentMaxY, s.y + 2); });
  floorColumns.forEach((c) => { contentMaxX = Math.max(contentMaxX, c.x + 1); contentMaxY = Math.max(contentMaxY, c.y + 1); });
  floorWalls.forEach((w) => { contentMaxX = Math.max(contentMaxX, w.x1, w.x2); contentMaxY = Math.max(contentMaxY, w.y1, w.y2); });
  const gridW = Math.max(GRID_MIN_W, contentMaxX + GRID_MARGIN);
  const gridH = Math.max(GRID_MIN_H, contentMaxY + GRID_MARGIN);

  // Switching tools away from 'polygon' used to silently throw away whatever
  // vertices had been placed — closing a shape required a precise click back
  // on the very first point, so anyone who instead just tapped another tool
  // (e.g. "Select") when they felt done saw their room vanish. A real,
  // already-a-triangle-or-more shape is finished instead of discarded; only
  // a too-short, genuinely unusable scribble (<3 points) is dropped.
  useEffect(() => {
    if (mode !== 'polygon' && polyPoints) {
      if (polyPoints.length >= 3) onAddPolygonRoom(polyPoints);
      setPolyPoints(null);
    }
  }, [mode]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape' && polyPoints) setPolyPoints(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [polyPoints]);

  // Shortest distance from a point to a finite line segment — used to hit-
  // test a standalone wall (a thin line, unlike a room's filled body) and
  // to find where along it a click landed.
  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq < 1e-9 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    const cx = x1 + t * dx, cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  function drawRoomShape(ctx, room, isSelected, fillColor) {
    if (room.points) {
      ctx.beginPath();
      room.points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x * PPM, p.y * PPM);
        else ctx.lineTo(p.x * PPM, p.y * PPM);
      });
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#c9a96e' : '#4b5563';
      ctx.lineWidth = Math.max(2, WALL_T * PPM);
      ctx.stroke();
    } else {
      ctx.fillStyle = fillColor;
      ctx.fillRect(room.gx * PPM, room.gy * PPM, room.gw * PPM, room.gh * PPM);
      ctx.strokeStyle = isSelected ? '#c9a96e' : '#4b5563';
      ctx.lineWidth = Math.max(2, WALL_T * PPM);
      ctx.strokeRect(room.gx * PPM, room.gy * PPM, room.gw * PPM, room.gh * PPM);
    }
  }

  function draw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Grid background.
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 1;
    for (let x = 0; x <= gridW; x++) {
      ctx.beginPath();
      ctx.moveTo(x * PPM, 0);
      ctx.lineTo(x * PPM, gridH * PPM);
      ctx.stroke();
    }
    for (let y = 0; y <= gridH; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * PPM);
      ctx.lineTo(gridW * PPM, y * PPM);
      ctx.stroke();
    }

    // Foundation/footing outline — only meaningful at the ground floor,
    // drawn behind the rooms so it reads as a reference line (standard
    // foundation-plan convention) rather than competing with the walls.
    if (showFoundation && activeFloor === 0) {
      const fp = foundationFootprint(rooms, 0);
      if (fp) {
        ctx.save();
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(
          (fp.minX - FOUNDATION_OVERHANG) * PPM,
          (fp.minY - FOUNDATION_OVERHANG) * PPM,
          (fp.maxX - fp.minX + FOUNDATION_OVERHANG * 2) * PPM,
          (fp.maxY - fp.minY + FOUNDATION_OVERHANG * 2) * PPM
        );
        ctx.restore();
      }
    }

    floorRooms.forEach((room, i) => {
      const isSelected = room.id === selectedRoomId;
      drawRoomShape(ctx, room, isSelected, room.color || ROOM_COLORS[i % ROOM_COLORS.length]);

      const cx = room.points ? room.points.reduce((s, p) => s + p.x, 0) / room.points.length : room.gx + room.gw / 2;
      const cy = room.points ? room.points.reduce((s, p) => s + p.y, 0) / room.points.length : room.gy + room.gh / 2;
      ctx.fillStyle = '#1b1e22';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(room.name, cx * PPM, cy * PPM);

      drawRoomDimensions(ctx, room, { line: '#9ca3af', text: '#6b7280' });

      (room.openings || []).forEach((o) => {
        const width = resolveOpeningWidth(o);
        const m = openingMarkPoints(room, o, width);
        const isOpeningSelected = selectedOpening && selectedOpening.roomId === room.id && selectedOpening.openingId === o.id;
        ctx.save();
        ctx.strokeStyle = isOpeningSelected ? '#c9a96e' : (o.kind === 'door' ? '#8b5e34' : '#3b82f6');
        ctx.lineWidth = Math.max(3, WALL_T * PPM + 2);
        ctx.beginPath();
        ctx.moveTo(m.x1 * PPM, m.y1 * PPM);
        ctx.lineTo(m.x2 * PPM, m.y2 * PPM);
        ctx.stroke();
        ctx.restore();
        if (o.kind === 'door') drawDoorSwing(ctx, room, o, isOpeningSelected ? '#c9a96e' : '#8b5e34');
      });

      // Resize handle, bottom-right corner, only for rectangular rooms when selected.
      if (isSelected && !room.points) {
        ctx.fillStyle = '#c9a96e';
        const hx = (room.gx + room.gw) * PPM, hy = (room.gy + room.gh) * PPM;
        ctx.fillRect(hx - 6, hy - 6, 12, 12);
      }
    });

    floorStairs.forEach((s) => {
      const rotation = s.rotation || 0;
      const { w, d } = stairEffectiveFootprint(floorToFloorH, rotation, s.width);
      const isSelected = s.id === selectedStairId;
      const x0 = (s.x - w / 2) * PPM, y0 = (s.y - d / 2) * PPM;
      ctx.strokeStyle = isSelected ? '#c9a96e' : '#6b5e3a';
      ctx.lineWidth = 2;
      ctx.strokeRect(x0, y0, w * PPM, d * PPM);
      drawStairSymbol(ctx, x0, y0, w, d, rotation, stairFootprint(floorToFloorH).numSteps, isSelected ? '#c9a96e' : '#6b5e3a');
    });

    // Pad footings under ground-floor columns — same dashed convention as
    // the wall footing outline above, drawn behind the column symbols.
    if (showFoundation && activeFloor === 0) {
      floorColumns.forEach((c) => {
        const size = c.size ?? COLUMN_SIZE;
        const padHalf = (size + FOUNDATION_OVERHANG * 2) / 2;
        ctx.save();
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect((c.x - padHalf) * PPM, (c.y - padHalf) * PPM, padHalf * 2 * PPM, padHalf * 2 * PPM);
        ctx.restore();
      });
    }

    floorColumns.forEach((c) => {
      const isSelected = c.id === selectedColumnId;
      const half = COLUMN_SIZE / 2;
      ctx.fillStyle = isSelected ? '#c9a96e' : '#6b7280';
      ctx.fillRect((c.x - half) * PPM, (c.y - half) * PPM, COLUMN_SIZE * PPM, COLUMN_SIZE * PPM);
      ctx.strokeStyle = '#374151';
      ctx.lineWidth = 1;
      ctx.strokeRect((c.x - half) * PPM, (c.y - half) * PPM, COLUMN_SIZE * PPM, COLUMN_SIZE * PPM);
    });

    // Standalone wall segments — drawn as a thick line (same visual weight
    // as a room's own walls) with small square handles at each endpoint
    // once selected, so a single endpoint can be dragged to stretch/angle
    // the wall without having to redraw the whole thing.
    floorWalls.forEach((w) => {
      const isSelected = w.id === selectedWallId;
      ctx.strokeStyle = isSelected ? '#c9a96e' : '#4b5563';
      ctx.lineWidth = Math.max(3, WALL_T * PPM);
      ctx.beginPath();
      ctx.moveTo(w.x1 * PPM, w.y1 * PPM);
      ctx.lineTo(w.x2 * PPM, w.y2 * PPM);
      ctx.stroke();
      if (isSelected) {
        ctx.fillStyle = '#c9a96e';
        [[w.x1, w.y1], [w.x2, w.y2]].forEach(([ex, ey]) => {
          ctx.fillRect(ex * PPM - 6, ey * PPM - 6, 12, 12);
        });
      }

      (w.openings || []).forEach((o) => {
        const width = resolveOpeningWidth(o);
        const m = wallOpeningMarkPoints(w, o, width);
        const isOpeningSelected = selectedOpening && selectedOpening.wallId === w.id && selectedOpening.openingId === o.id;
        ctx.save();
        ctx.strokeStyle = isOpeningSelected ? '#c9a96e' : (o.kind === 'door' ? '#8b5e34' : '#3b82f6');
        ctx.lineWidth = Math.max(3, WALL_T * PPM + 2);
        ctx.beginPath();
        ctx.moveTo(m.x1 * PPM, m.y1 * PPM);
        ctx.lineTo(m.x2 * PPM, m.y2 * PPM);
        ctx.stroke();
        ctx.restore();
        if (o.kind === 'door') drawWallDoorSwing(ctx, w, o, isOpeningSelected ? '#c9a96e' : '#8b5e34');
      });
    });

    const wallDrag = dragRef.current;
    if (wallDrag && wallDrag.kind === 'new-wall') {
      ctx.strokeStyle = '#c9a96e';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = Math.max(3, WALL_T * PPM);
      ctx.beginPath();
      ctx.moveTo(wallDrag.startX * PPM, wallDrag.startY * PPM);
      ctx.lineTo(wallDrag.curX * PPM, wallDrag.curY * PPM);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live preview while placing a polygon room. The first vertex is drawn
    // larger/highlighted once the shape is closable (>=3 points) — it's the
    // "click here to close" target, and a double-click/double-tap anywhere
    // finishes the shape too, so this marker is a hint, not the only way.
    if (polyPoints && polyPoints.length) {
      const closable = polyPoints.length >= 3;
      ctx.strokeStyle = '#c9a96e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      polyPoints.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x * PPM, p.y * PPM);
        else ctx.lineTo(p.x * PPM, p.y * PPM);
      });
      if (cursor) ctx.lineTo(cursor.x * PPM, cursor.y * PPM);
      ctx.stroke();
      ctx.fillStyle = '#c9a96e';
      polyPoints.forEach((p, i) => {
        ctx.beginPath();
        ctx.arc(p.x * PPM, p.y * PPM, i === 0 && closable ? 8 : 4, 0, Math.PI * 2);
        ctx.fill();
        if (i === 0 && closable) {
          ctx.strokeStyle = '#1b1e22';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      });
    }

    const drag = dragRef.current;
    if (drag && drag.kind === 'new-room') {
      const x = Math.min(drag.startX, drag.curX), y = Math.min(drag.startY, drag.curY);
      const w = Math.abs(drag.curX - drag.startX), h = Math.abs(drag.curY - drag.startY);
      ctx.strokeStyle = '#c9a96e';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect(x * PPM, y * PPM, w * PPM, h * PPM);
      ctx.setLineDash([]);
    }
    if (drag && drag.kind === 'new-circle') {
      const radius = Math.max(MIN_CIRCLE_RADIUS, Math.hypot(drag.curX - drag.centerX, drag.curY - drag.centerY));
      ctx.strokeStyle = '#c9a96e';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(drag.centerX * PPM, drag.centerY * PPM, radius * PPM, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  useEffect(draw);

  function toPlan(e) {
    const rect = canvasRef.current.getBoundingClientRect();
    return clientToPlanMeters(e.clientX, e.clientY, rect, gridW, gridH);
  }

  function touchToleranceMeters() {
    const rect = canvasRef.current && canvasRef.current.getBoundingClientRect();
    if (!rect || !rect.width) return TOUCH_TOLERANCE_PX / PPM;
    return TOUCH_TOLERANCE_PX / (rect.width / gridW);
  }

  function roomAt(cx, cy) {
    return floorRooms.find((r) =>
      r.points ? pointInPolygon(r.points, cx, cy) : (cx >= r.gx && cx <= r.gx + r.gw && cy >= r.gy && cy <= r.gy + r.gh)
    );
  }

  function handlePointerDown(e) {
    const { x: cx, y: cy } = toPlan(e);

    if (mode === 'room') {
      dragRef.current = { kind: 'new-room', startX: snap(cx), startY: snap(cy), curX: cx, curY: cy };
      draw();
      return;
    }

    if (mode === 'wall') {
      dragRef.current = { kind: 'new-wall', startX: snap(cx), startY: snap(cy), curX: cx, curY: cy };
      draw();
      return;
    }

    if (mode === 'circle') {
      dragRef.current = { kind: 'new-circle', centerX: snap(cx), centerY: snap(cy), curX: cx, curY: cy };
      draw();
      return;
    }

    if (mode === 'polygon') {
      const pt = { x: snap(cx), y: snap(cy) };
      if (polyPoints && polyPoints.length >= 3) {
        const first = polyPoints[0];
        if (Math.hypot(pt.x - first.x, pt.y - first.y) <= touchToleranceMeters()) {
          onAddPolygonRoom(polyPoints);
          setPolyPoints(null);
          return;
        }
      }
      setPolyPoints((prev) => (prev ? [...prev, pt] : [pt]));
      return;
    }

    if (mode === 'door' || mode === 'window') {
      const width = mode === 'door' ? DOOR_W : WIN_W;
      const hit = hitTestWalls(floorRooms, cx, cy, width, mode, undefined, undefined, floorWalls);
      if (hit) {
        if (hit.wallId) onAddWallOpening(hit.wallId, mode, hit.position);
        else onAddOpening(hit.roomId, mode, hit.wall, hit.edgeIndex, hit.position);
      }
      return;
    }

    if (mode === 'stairs') {
      const placed = hitTestGridForStair(gridW, gridH, snap(cx), snap(cy), floorToFloorH, 0);
      if (placed) onAddStair({ floor: activeFloor, x: placed.x, y: placed.y, rotation: 0 });
      return;
    }

    if (mode === 'column') {
      onAddColumn({ floor: activeFloor, x: snap(cx), y: snap(cy) });
      return;
    }

    // select mode: openings, then stairs, then columns, then room body/handle.
    const openingHit = hitTestOpenings(floorRooms, cx, cy, floorWalls);
    if (openingHit) {
      onSelectOpening(
        openingHit.wallId
          ? { wallId: openingHit.wallId, openingId: openingHit.id }
          : { roomId: openingHit.roomId, openingId: openingHit.id }
      );
      onSelectStair(null);
      onSelectColumn(null);
      onSelectWall(null);
      return;
    }
    onSelectOpening(null);

    const stairHit = hitTestStairs(floorStairs, rooms, wallHeight, cx, cy);
    if (stairHit) {
      onSelectStair(stairHit.id);
      onSelectColumn(null);
      onSelectRoom(null);
      onSelectWall(null);
      dragRef.current = { kind: 'move-stair', stairId: stairHit.id, offsetX: cx - stairHit.x, offsetY: cy - stairHit.y, rotation: stairHit.rotation, width: stairHit.width };
      return;
    }
    onSelectStair(null);

    const colTolerance = touchToleranceMeters();
    const columnHit = floorColumns.find((c) => Math.hypot(cx - c.x, cy - c.y) <= colTolerance);
    if (columnHit) {
      onSelectColumn(columnHit.id);
      onSelectRoom(null);
      onSelectWall(null);
      dragRef.current = { kind: 'move-column', columnId: columnHit.id, offsetX: cx - columnHit.x, offsetY: cy - columnHit.y };
      return;
    }
    onSelectColumn(null);

    // Standalone walls: an endpoint handle (only shown once selected) takes
    // priority over grabbing the body, same pattern as a room's own resize
    // handle — stretch one end, or drag the whole segment by its line.
    const wallTolerance = touchToleranceMeters();
    if (selectedWallId) {
      const selectedWall = floorWalls.find((w) => w.id === selectedWallId);
      if (selectedWall) {
        const nearStart = Math.hypot(cx - selectedWall.x1, cy - selectedWall.y1) <= wallTolerance;
        const nearEnd = Math.hypot(cx - selectedWall.x2, cy - selectedWall.y2) <= wallTolerance;
        if (nearStart || nearEnd) {
          dragRef.current = { kind: 'resize-wall-end', wallId: selectedWall.id, end: nearStart ? 1 : 2, fixed: nearStart ? { x: selectedWall.x2, y: selectedWall.y2 } : { x: selectedWall.x1, y: selectedWall.y1 } };
          return;
        }
      }
    }
    const wallHit = floorWalls.find((w) => distToSegment(cx, cy, w.x1, w.y1, w.x2, w.y2) <= wallTolerance);
    if (wallHit) {
      onSelectWall(wallHit.id);
      onSelectRoom(null);
      dragRef.current = { kind: 'move-wall', wallId: wallHit.id, startX1: wallHit.x1, startY1: wallHit.y1, startX2: wallHit.x2, startY2: wallHit.y2, offsetX: cx, offsetY: cy };
      return;
    }
    onSelectWall(null);

    const room = roomAt(cx, cy);
    if (!room) {
      onSelectRoom(null);
      return;
    }
    onSelectRoom(room.id);

    if (room.points) {
      dragRef.current = { kind: 'move-polygon', roomId: room.id, startPoints: room.points, offsetX: cx, offsetY: cy };
      return;
    }

    const handleX = room.gx + room.gw, handleY = room.gy + room.gh;
    const isHandle = Math.abs(cx - handleX) < 0.25 && Math.abs(cy - handleY) < 0.25;
    dragRef.current = isHandle
      ? { kind: 'resize', roomId: room.id, startGx: room.gx, startGy: room.gy }
      : { kind: 'move', roomId: room.id, offsetX: cx - room.gx, offsetY: cy - room.gy };
  }

  function handlePointerMove(e) {
    if (mode === 'polygon' && polyPoints) {
      const { x: cx, y: cy } = toPlan(e);
      setCursor({ x: snap(cx), y: snap(cy) });
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    const { x: cx, y: cy } = toPlan(e);

    if (drag.kind === 'new-room') {
      drag.curX = cx;
      drag.curY = cy;
      draw();
      return;
    }
    if (drag.kind === 'new-wall') {
      drag.curX = snap(cx);
      drag.curY = snap(cy);
      draw();
      return;
    }
    if (drag.kind === 'new-circle') {
      drag.curX = cx;
      drag.curY = cy;
      draw();
      return;
    }
    if (drag.kind === 'move-wall') {
      const dx = snap(cx - drag.offsetX), dy = snap(cy - drag.offsetY);
      if (dx === 0 && dy === 0) return;
      onMoveWall(drag.wallId, drag.startX1 + dx, drag.startY1 + dy, drag.startX2 + dx, drag.startY2 + dy);
      return;
    }
    if (drag.kind === 'resize-wall-end') {
      const x = snap(cx), y = snap(cy);
      const wall = drag.end === 1
        ? { x1: x, y1: y, x2: drag.fixed.x, y2: drag.fixed.y }
        : { x1: drag.fixed.x, y1: drag.fixed.y, x2: x, y2: y };
      onMoveWall(drag.wallId, wall.x1, wall.y1, wall.x2, wall.y2);
      return;
    }
    if (drag.kind === 'move') {
      const room = rooms.find((r) => r.id === drag.roomId);
      if (!room) return;
      const gx = snap(Math.max(0, Math.min(gridW - room.gw, cx - drag.offsetX)));
      const gy = snap(Math.max(0, Math.min(gridH - room.gh, cy - drag.offsetY)));
      onMoveRoom(drag.roomId, gx, gy);
      return;
    }
    if (drag.kind === 'move-polygon') {
      const dx = snap(cx - drag.offsetX), dy = snap(cy - drag.offsetY);
      if (dx === 0 && dy === 0) return;
      const translated = drag.startPoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      onMovePolygonRoom(drag.roomId, translated);
      return;
    }
    if (drag.kind === 'resize') {
      const room = rooms.find((r) => r.id === drag.roomId);
      const roomType = getRoomType(room && room.room_type, standard);
      const gw = snap(Math.max(roomType.minW, cx - drag.startGx));
      const gh = snap(Math.max(roomType.minH, cy - drag.startGy));
      onResizeRoom(drag.roomId, gw, gh);
      return;
    }
    if (drag.kind === 'move-stair') {
      const placed = hitTestGridForStair(gridW, gridH, snap(cx - drag.offsetX), snap(cy - drag.offsetY), floorToFloorH, drag.rotation, drag.width);
      if (placed) onMoveStair(drag.stairId, placed.x, placed.y, drag.rotation);
      return;
    }
    if (drag.kind === 'move-column') {
      const x = snap(Math.max(0, Math.min(gridW, cx - drag.offsetX)));
      const y = snap(Math.max(0, Math.min(gridH, cy - drag.offsetY)));
      onMoveColumn(drag.columnId, x, y);
    }
  }

  // A second way to close a free-form shape, alongside clicking back on the
  // first point: double-click/double-tap finishes it from anywhere, which
  // doesn't require landing precisely on that first vertex.
  function handleDoubleClick() {
    if (mode === 'polygon' && polyPoints && polyPoints.length >= 3) {
      onAddPolygonRoom(polyPoints);
      setPolyPoints(null);
    }
  }

  function handlePointerUp() {
    const drag = dragRef.current;
    if (drag && drag.kind === 'new-room') {
      const x = snap(Math.min(drag.startX, drag.curX));
      const y = snap(Math.min(drag.startY, drag.curY));
      const w = Math.max(MIN_ROOM_SIZE, snap(Math.abs(drag.curX - drag.startX)));
      const h = Math.max(MIN_ROOM_SIZE, snap(Math.abs(drag.curY - drag.startY)));
      onAddRoom({ gx: x, gy: y, gw: w, gh: h, floor: activeFloor });
    }
    if (drag && drag.kind === 'new-wall') {
      const length = Math.hypot(drag.curX - drag.startX, drag.curY - drag.startY);
      if (length >= MIN_WALL_LENGTH) {
        onAddWall({ x1: drag.startX, y1: drag.startY, x2: drag.curX, y2: drag.curY, floor: activeFloor });
      }
    }
    if (drag && drag.kind === 'new-circle') {
      const radius = Math.max(MIN_CIRCLE_RADIUS, snap(Math.hypot(drag.curX - drag.centerX, drag.curY - drag.centerY)));
      onAddPolygonRoom(circlePoints(drag.centerX, drag.centerY, radius));
    }
    dragRef.current = null;
    draw();
  }

  return (
    <canvas
      ref={canvasRef}
      width={gridW * PPM}
      height={gridH * PPM}
      style={{
        background: '#fff', touchAction: 'none', cursor: mode === 'select' ? 'default' : 'crosshair',
        // The canvas's pixel grid stays fixed (gridW/gridH * PPM) so drawing
        // math never changes, but its CSS size always fills the container's
        // width (not just shrinks to fit one narrower than it) —
        // clientToPlanMeters() already maps clicks by ratio against the
        // canvas's *displayed* rect, so this scaling never throws off
        // hit-testing or room placement either way. width:'100%' (not just
        // maxWidth) is what actually makes gridW/gridH's auto-fit sizing
        // above do anything: with only maxWidth, a small design's smaller
        // native pixel size (gridW*PPM) just left the extra container width
        // as blank space instead of scaling the drawing up to use it.
        width: '100%', height: 'auto', display: 'block'
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      onDoubleClick={handleDoubleClick}
    />
  );
}
