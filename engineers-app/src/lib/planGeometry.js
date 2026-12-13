// دوال هندسية/رسم/التقاط خاصة بالمخطط 2D — بلا React، بمدخلات/مخرجات صريحة بالكامل (بلا حالة
// مشتركة)، تُستخدم من المكوّن الرئيسي (رسم المخطط الحي والتفاعل) ومن رسم نسخة الطباعة/PDF.
import { FURNITURE_KINDS, computeFloorBaseYMap, stairFootprint, roomArea, wallRangeKey, resolveOpeningWidth } from "./build3d";

/** @typedef {import("./types").Room} Room */
/** @typedef {import("./types").Point} Point */
/** @typedef {import("./types").Opening} Opening */
/** @typedef {import("./types").FurnitureItem} FurnitureItem */
/** @typedef {import("./types").Stair} Stair */

export const PPM = 32;

/**
 * @param {number} v
 * @param {number} [step]
 * @returns {number}
 */
export function snap(v, step = 0.5) {
  return Math.round(v / step) * step;
}
/**
 * @param {number} v
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

// ====== زوم/تحريك المخطط 2D ======
// الزوم مطبَّق كقياس CSS للكانفاس (عرض/ارتفاع بالبكسل = أبعاد المخطط × الزوم)، والتحريك
// (pan) هو تمرير الحاوية الأب العادي. الرسم نفسه بيضل بإحداثيات المخطط الخام (متر × PPM)
// — الزوم بينضاف كمصفوفة تحويل وحدة وحدة على السياق (setTransform) وقت الرسم، فما في ولا
// سطر رسم لازم يعرف شي عن الزوم، والنتيجة بتضل حادّة بأي تكبير (مو صورة مكبّرة ضبابية).
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 6;
export const ZOOM_STEP = 1.25; // نسبة كل ضغطة زر تكبير/تصغير

/**
 * حصر مستوى الزوم ضمن المدى المسموح (وحماية من قيم غير رقمية).
 * @param {number} z
 * @returns {number}
 */
export function clampZoom(z) {
  if (!Number.isFinite(z)) return 1;
  return clamp(z, MIN_ZOOM, MAX_ZOOM);
}

/**
 * زوم "الملاءمة" — أكبر تكبير بيخلي المخطط كامل يدخل ضمن الحاوية المتوفرة.
 * ما بيتجاوز 1 عمداً: هيك عرض البداية بيضل مطابق تماماً للسلوك القديم (`maxWidth: 100%`
 * — تصغير عند اللزوم بس، بلا تكبير تلقائي لمخطط صغير على شاشة كبيرة).
 * @param {number} boxW عرض الحاوية بالبكسل
 * @param {number} boxH ارتفاع الحاوية بالبكسل
 * @param {number} gridW عرض الأرض بالمتر
 * @param {number} gridH عمق الأرض بالمتر
 * @param {number} [pad] هامش بالبكسل بيتترك حوالين المخطط
 * @returns {number}
 */
export function computeFitZoom(boxW, boxH, gridW, gridH, pad = 32) {
  const planW = gridW * PPM, planH = gridH * PPM;
  if (!(boxW > 0) || !(boxH > 0) || !(planW > 0) || !(planH > 0)) return 1;
  const ratio = Math.min((boxW - pad) / planW, (boxH - pad) / planH);
  return clampZoom(Math.min(1, ratio));
}

/**
 * تحويل إحداثيات مؤشر (بكسل شاشة) لإحداثيات المخطط بالمتر.
 * بيعتمد على **نسبة** موقع المؤشر داخل المستطيل المقاس فعلياً للكانفاس، فهو مستقل تماماً
 * عن مستوى الزوم وعن كثافة بكسل الشاشة (devicePixelRatio) — ما بيحتاج يعرف ولا وحدة منهم.
 * @param {number} clientX
 * @param {number} clientY
 * @param {{left: number, top: number, width: number, height: number}} rect ناتج getBoundingClientRect للكانفاس
 * @param {number} gridW عرض الأرض بالمتر
 * @param {number} gridH عمق الأرض بالمتر
 * @returns {Point}
 */
export function clientToPlanMeters(clientX, clientY, rect, gridW, gridH) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return { x: 0, y: 0 };
  return {
    x: clamp(((clientX - rect.left) / rect.width) * gridW, 0, gridW),
    y: clamp(((clientY - rect.top) / rect.height) * gridH, 0, gridH),
  };
}

// Single shared floor-label function (also used by Toolbar.jsx's floor
// tabs, which used to keep its own near-identical copy) so the UI tabs,
// the exported PNG's filename, and the DXF floor-section labels always
// agree — `t` defaults to the identity function so a caller with no
// i18n context (none currently) still gets a sensible English label
// instead of throwing.
/**
 * @param {number} n
 * @param {(s: string) => string} [t]
 * @returns {string}
 */
export function floorLabel(n, t = (s) => s) {
  return n === 0 ? t('Ground Floor') : t('Floor') + ' ' + n;
}
export const FLOOR_CAP = 12;

// Cap on buildings within one project's site plan — same reasoning as
// FLOOR_CAP (a generous ceiling for a residential complex, not a real
// architectural limit).
export const BUILDING_CAP = 12;

export const WALL_SNAP_TOLERANCE = 0.3; // بالمتر — كافي لالتقاط جدار بسماكة 0.15م بدون ما يلتقط جدار غرفة تانية غلط
export const OPENING_HIT_TOLERANCE = 0.22; // بالمتر — لالتقاط النقر على علامة باب/نافذة موجودة لتحديدها

/**
 * @param {number} px
 * @param {number} py
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {{ dist: number, t: number }}
 */
export function pointSegDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  const cx = x1 + t * dx, cy = y1 + t * dy;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

// بيلاقي أقرب جدار (لأي غرفة) لنقطة ضغط/تمرير معيّنة، ضمن مسافة التقاط معقولة،
// وبيتأكد إنه في مجال كافي للفتحة الجديدة بلا تداخل مع فتحة موجودة أصلاً
/**
 * @param {Room[]} rooms
 * @param {number} cx
 * @param {number} cy
 * @param {number} openingWidth
 * @param {"door"|"window"} kind
 * @param {Map<string, {start: number, end: number}[]>} [sharedRanges]
 * @param {string} [excludeOpeningId]
 * @param {{ id: string, x1: number, y1: number, x2: number, y2: number, openings?: Opening[] }[]} [walls] - جدران منفردة (مو ضلع غرفة)
 * @returns {({ roomId: string, edgeIndex: number, position: number } | { roomId: string, wall: string, position: number } | { wallId: string, position: number }) | null}
 */
export function hitTestWalls(rooms, cx, cy, openingWidth, kind, sharedRanges, excludeOpeningId, walls = []) {
  let best = null;
  rooms.forEach((r) => {
    if (r.points) {
      for (let i = 0; i < r.points.length; i++) {
        const p1 = r.points[i], p2 = r.points[(i + 1) % r.points.length];
        const length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const { dist, t } = pointSegDist(cx, cy, p1.x, p1.y, p2.x, p2.y);
        const rawPosition = t * length;
        // نافذة على جزء مشترك مع غرفة جارة ما إلها معنى (بتطل على غرفة تانية) — نفس
        // قاعدة الجدران المستطيلة المشتركة بالضبط، وعبر نفس الخريطة
        if (kind === "window") {
          const ranges = sharedRanges?.get(wallRangeKey(r.id, null, i));
          if (ranges?.some((rg) => rawPosition >= rg.start - 0.001 && rawPosition <= rg.end + 0.001)) continue;
        }
        if (!best || dist < best.dist) best = { dist, roomId: r.id, edgeIndex: i, length, rawPosition };
      }
      return;
    }
    const walls = [
      { wall: "top", x1: r.gx, y1: r.gy, x2: r.gx + r.gw, y2: r.gy, length: r.gw },
      { wall: "bottom", x1: r.gx, y1: r.gy + r.gh, x2: r.gx + r.gw, y2: r.gy + r.gh, length: r.gw },
      { wall: "left", x1: r.gx, y1: r.gy, x2: r.gx, y2: r.gy + r.gh, length: r.gh },
      { wall: "right", x1: r.gx + r.gw, y1: r.gy, x2: r.gx + r.gw, y2: r.gy + r.gh, length: r.gh },
    ];
    walls.forEach((w) => {
      const { dist, t } = pointSegDist(cx, cy, w.x1, w.y1, w.x2, w.y2);
      const rawPosition = t * w.length;
      if (kind === "window") {
        const ranges = sharedRanges?.get(wallRangeKey(r.id, w.wall, null));
        if (ranges?.some((rg) => rawPosition >= rg.start - 0.001 && rawPosition <= rg.end + 0.001)) return;
      }
      if (!best || dist < best.dist) best = { dist, roomId: r.id, wall: w.wall, length: w.length, rawPosition };
    });
  });

  // جدران منفردة — ما إلها غرفة جارة فعنصر "نافذة بتطل على غرفة تانية" ما إله معنى هون
  walls.forEach((w) => {
    const length = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    const { dist, t } = pointSegDist(cx, cy, w.x1, w.y1, w.x2, w.y2);
    const rawPosition = t * length;
    if (!best || dist < best.dist) best = { dist, wallId: w.id, length, rawPosition, isStandaloneWall: true };
  });

  if (!best || best.dist > WALL_SNAP_TOLERANCE) return null;
  if (best.length < openingWidth) return null;

  const half = openingWidth / 2;
  const position = clamp(best.rawPosition, half, best.length - half);

  if (best.isStandaloneWall) {
    const wall = walls.find((w) => w.id === best.wallId);
    const existing = (wall.openings || []).filter((o) => o.id !== excludeOpeningId);
    const overlaps = existing.some((o) => {
      const ow = resolveOpeningWidth(o);
      return position - half < o.position + ow / 2 && position + half > o.position - ow / 2;
    });
    if (overlaps) return null;
    return { wallId: best.wallId, position };
  }

  const isEdge = best.wall == null;

  const room = rooms.find((r) => r.id === best.roomId);
  const existing = (room.openings || []).filter((o) =>
    (isEdge ? o.edge_index === best.edgeIndex : o.wall === best.wall) && o.id !== excludeOpeningId
  );
  const overlaps = existing.some((o) => {
    const ow = resolveOpeningWidth(o);
    return position - half < o.position + ow / 2 && position + half > o.position - ow / 2;
  });
  if (overlaps) return null;

  return isEdge
    ? { roomId: best.roomId, edgeIndex: best.edgeIndex, position }
    : { roomId: best.roomId, wall: best.wall, position };
}

// بيلاقي أقرب فتحة (باب/نافذة) موجودة لنقطة نقر معيّنة، لتحديدها (حذف/نقل) — بالغرف أو
// بالجدران المنفردة (walls[])
/**
 * @param {Room[]} rooms
 * @param {number} cx
 * @param {number} cy
 * @param {{ id: string, x1: number, y1: number, x2: number, y2: number, openings?: Opening[] }[]} [walls]
 * @returns {{ dist: number, roomId?: string, wallId?: string, id: string, wall: string|undefined, edgeIndex: number|undefined, position: number, kind: string } | null}
 */
export function hitTestOpenings(rooms, cx, cy, walls = []) {
  let best = null;
  rooms.forEach((r) => {
    (r.openings || []).forEach((o) => {
      const width = resolveOpeningWidth(o);
      const m = openingMarkPoints(r, o, width);
      const { dist } = pointSegDist(cx, cy, m.x1, m.y1, m.x2, m.y2);
      if (!best || dist < best.dist) best = { dist, roomId: r.id, id: o.id, wall: o.wall, edgeIndex: o.edge_index, position: o.position, kind: o.kind };
    });
  });
  walls.forEach((w) => {
    (w.openings || []).forEach((o) => {
      const width = resolveOpeningWidth(o);
      const m = wallOpeningMarkPoints(w, o, width);
      const { dist } = pointSegDist(cx, cy, m.x1, m.y1, m.x2, m.y2);
      if (!best || dist < best.dist) best = { dist, wallId: w.id, id: o.id, position: o.position, kind: o.kind };
    });
  });
  if (!best || best.dist > OPENING_HIT_TOLERANCE) return null;
  return best;
}

// بيرجع نقطتين لرسم علامة فتحة (بمساحة المخطط 2D بالمتر) — على جدار مستطيل مسمّى (wall)
// أو على ضلع شكل حر (edge_index، القيمتين بالكائن opening، نفس شكل صف قاعدة البيانات)
/**
 * @param {Pick<Room, "points"|"gx"|"gy"|"gw"|"gh">} room
 * @param {Opening & { edgeIndex?: number }} opening
 * @param {number} width
 * @returns {{ x1: number, y1: number, x2: number, y2: number }}
 */
export function openingMarkPoints(room, opening, width) {
  const half = width / 2;
  if (room.points) {
    const i = opening.edgeIndex ?? opening.edge_index;
    const p1 = room.points[i], p2 = room.points[(i + 1) % room.points.length];
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const t0 = (opening.position - half) / len, t1 = (opening.position + half) / len;
    return {
      x1: p1.x + (p2.x - p1.x) * t0, y1: p1.y + (p2.y - p1.y) * t0,
      x2: p1.x + (p2.x - p1.x) * t1, y2: p1.y + (p2.y - p1.y) * t1,
    };
  }
  const { wall, position } = opening;
  if (wall === "top" || wall === "bottom") {
    const y = wall === "top" ? room.gy : room.gy + room.gh;
    return { x1: room.gx + position - half, y1: y, x2: room.gx + position + half, y2: y };
  }
  const x = wall === "left" ? room.gx : room.gx + room.gw;
  return { x1: x, y1: room.gy + position - half, x2: x, y2: room.gy + position + half };
}

export const DIM_OFFSET = 0.35; // بالمتر — بعد خط القياس عن حافة الغرفة
export const DIM_EXT = 0.08; // بالمتر — مقدار تجاوز خط التمديد لخط القياس

// خطوط قياس بأسلوب المخططات الهندسية حوالين كل ضلع من غرفة مستطيلة — خط قياس بخطوط تمديد
// صغيرة بالطرفين ورقم الطول بالمنتصف (نفس فكرة القياسات على مخططات AutoCAD الاحترافية).
// الغرف الحرة (points) لسا برّا النطاق هون تحديداً: ما إلها بُعدان بسيطان (عرض × عمق)
// تنكتب بخطي قياس زي المستطيل، بيلزمها قياس لكل ضلع بزاويته — بس مساحتها الإجمالية ظاهرة
// عبر roomArea (وهاد قيد خاص بالقياسات لحالها، مو قيد عام على الغرف الحرة)
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Pick<Room, "points"|"gx"|"gy"|"gw"|"gh">} room
 * @param {{ line: string, text: string }} colors
 */
export function drawRoomDimensions(ctx, room, colors) {
  if (room.points) return;
  const { gx, gy, gw, gh } = room;
  ctx.save();
  ctx.strokeStyle = colors.line;
  ctx.fillStyle = colors.text;
  ctx.lineWidth = 1;
  ctx.font = "10px 'IBM Plex Mono', monospace";
  ctx.textAlign = "center";

  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1 * PPM, y1 * PPM);
    ctx.lineTo(x2 * PPM, y2 * PPM);
    ctx.stroke();
  };

  const topY = gy - DIM_OFFSET;
  line(gx, gy, gx, topY - DIM_EXT);
  line(gx + gw, gy, gx + gw, topY - DIM_EXT);
  line(gx, topY, gx + gw, topY);
  ctx.fillText(gw.toFixed(2), (gx + gw / 2) * PPM, (topY - 0.06) * PPM);

  const bottomY = gy + gh + DIM_OFFSET;
  line(gx, gy + gh, gx, bottomY + DIM_EXT);
  line(gx + gw, gy + gh, gx + gw, bottomY + DIM_EXT);
  line(gx, bottomY, gx + gw, bottomY);
  ctx.fillText(gw.toFixed(2), (gx + gw / 2) * PPM, (bottomY + 0.16) * PPM);

  const leftX = gx - DIM_OFFSET;
  line(gx, gy, leftX - DIM_EXT, gy);
  line(gx, gy + gh, leftX - DIM_EXT, gy + gh);
  line(leftX, gy, leftX, gy + gh);
  ctx.save();
  ctx.translate(leftX * PPM - 6, (gy + gh / 2) * PPM);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(gh.toFixed(2), 0, 0);
  ctx.restore();

  const rightX = gx + gw + DIM_OFFSET;
  line(gx + gw, gy, rightX + DIM_EXT, gy);
  line(gx + gw, gy + gh, rightX + DIM_EXT, gy + gh);
  line(rightX, gy, rightX, gy + gh);
  ctx.save();
  ctx.translate(rightX * PPM + 6, (gy + gh / 2) * PPM);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(gh.toFixed(2), 0, 0);
  ctx.restore();

  ctx.restore();
}

// مركز تقريبي للغرفة — bounding box للمستطيل، ومعدّل رؤوس الشكل الحر (كافي لتحديد "جهة
// الداخل" لقوس الباب، مش لازم يكون مركز المساحة الدقيق)
/**
 * @param {{ points?: Point[], gx?: number, gy?: number, gw?: number, gh?: number }} room
 * @returns {Point}
 */
export function roomCentroid(room) {
  if (room.points && room.points.length) {
    const n = room.points.length;
    return {
      x: room.points.reduce((s, p) => s + p.x, 0) / n,
      y: room.points.reduce((s, p) => s + p.y, 0) / n,
    };
  }
  return { x: room.gx + room.gw / 2, y: room.gy + room.gh / 2 };
}

// قوس اتجاه فتح الباب + خط الباب المفتوح (الشيش) — نفس الرمز المعياري بالمخططات الهندسية.
// اتجاه الفتح يُحسب ديناميكياً (بدل جدول ثابت لأربع جهات) عشان يشتغل على أي زاوية جدار —
// مايل بالغرف الحرة أو محاذي بالمستطيلة: عمودَي اتجاه الضلع (m.x2-m.x1)، وبنختار العمود
// يلي بيأشّر لمركز الغرفة (الباب بيفتح لداخلها دايماً — قرار الإصدار الأول، بلا عمود
// بقاعدة البيانات لاختيار الاتجاه). المفصلة (hinge) دايماً بالطرف الأول لعلامة الفتحة
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Pick<Room, "points"|"gx"|"gy"|"gw"|"gh">} room
 * @param {Opening & { edgeIndex?: number }} opening
 * @param {string} color
 */
export function drawDoorSwing(ctx, room, opening, color) {
  if (opening.kind !== "door") return;
  const w = resolveOpeningWidth(opening);
  const m = openingMarkPoints(room, opening, w);
  const dx = m.x2 - m.x1, dy = m.y2 - m.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;

  const n1 = { x: -dy / len, y: dx / len }, n2 = { x: dy / len, y: -dx / len };
  const c = roomCentroid(room);
  const midX = (m.x1 + m.x2) / 2, midY = (m.y1 + m.y2) / 2;
  const toCenter = { x: c.x - midX, y: c.y - midY };
  const n = (n1.x * toCenter.x + n1.y * toCenter.y) >= 0 ? n1 : n2;

  const closedAngle = Math.atan2(dy, dx);
  const openAngle = Math.atan2(n.y, n.x);
  let diff = openAngle - closedAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff <= -Math.PI) diff += Math.PI * 2;
  const ccw = diff < 0;

  const cx = m.x1, cy = m.y1;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.arc(cx * PPM, cy * PPM, w * PPM, closedAngle, openAngle, ccw);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(cx * PPM, cy * PPM);
  ctx.lineTo((cx + w * Math.cos(openAngle)) * PPM, (cy + w * Math.sin(openAngle)) * PPM);
  ctx.stroke();
  ctx.restore();
}

// نسخة openingMarkPoints لجدار منفرد (walls[], مو ضلع غرفة) — opening.position بالمتر من
// الطرف الأول (wall.x1/y1)، نفس حساب فرع الضلع الحر أعلاه بالضبط بس بإحداثيات الجدار مباشرة
// (الجدار المنفرد ما إله points/gx/gy يوصف بيها، بس x1/y1/x2/y2)
/**
 * @param {{ x1: number, y1: number, x2: number, y2: number }} wall
 * @param {Opening} opening
 * @param {number} width
 * @returns {{ x1: number, y1: number, x2: number, y2: number }}
 */
export function wallOpeningMarkPoints(wall, opening, width) {
  const half = width / 2;
  const len = Math.hypot(wall.x2 - wall.x1, wall.y2 - wall.y1) || 1;
  const t0 = (opening.position - half) / len, t1 = (opening.position + half) / len;
  return {
    x1: wall.x1 + (wall.x2 - wall.x1) * t0, y1: wall.y1 + (wall.y2 - wall.y1) * t0,
    x2: wall.x1 + (wall.x2 - wall.x1) * t1, y2: wall.y1 + (wall.y2 - wall.y1) * t1,
  };
}

// نسخة drawDoorSwing لجدار منفرد — ما إله "داخل غرفة" يحدد اتجاه الفتح (الجدار المنفرد
// مش محيط بغرفة)، فبيفتح دايماً لنفس الجهة (n1) بدل اختيار الجهة الأقرب لمركز غرفة
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ x1: number, y1: number, x2: number, y2: number }} wall
 * @param {Opening} opening
 * @param {string} color
 */
export function drawWallDoorSwing(ctx, wall, opening, color) {
  if (opening.kind !== "door") return;
  const w = resolveOpeningWidth(opening);
  const m = wallOpeningMarkPoints(wall, opening, w);
  const dx = m.x2 - m.x1, dy = m.y2 - m.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;

  const n = { x: -dy / len, y: dx / len };
  const closedAngle = Math.atan2(dy, dx);
  const openAngle = Math.atan2(n.y, n.x);
  let diff = openAngle - closedAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff <= -Math.PI) diff += Math.PI * 2;
  const ccw = diff < 0;

  const cx = m.x1, cy = m.y1;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.arc(cx * PPM, cy * PPM, w * PPM, closedAngle, openAngle, ccw);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(cx * PPM, cy * PPM);
  ctx.lineTo((cx + w * Math.cos(openAngle)) * PPM, (cy + w * Math.sin(openAngle)) * PPM);
  ctx.stroke();
  ctx.restore();
}

// خطوط الدرجات — الرمز المعياري لسلم بمخطط هندسي (بدل مستطيل فاضي بكتابة "سلم" بس).
// sx/sy بالبكسل (زاوية مربط الإحاطة)، w/sd بالمتر (بعد التبديل حسب الدوران — نفس مخرجات
// stairEffectiveFootprint). عدد الخطوط محدود بـ 16 حتى لو numSteps الفعلي أكبر، تجنّب
// ازدحام بصري بسلالم طوابق عالية الارتفاع
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} sx
 * @param {number} sy
 * @param {number} w
 * @param {number} sd
 * @param {number} rotation
 * @param {number} numSteps
 * @param {string} color
 */
export function drawStairSymbol(ctx, sx, sy, w, sd, rotation, numSteps, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  const steps = clamp(numSteps, 2, 16);
  const swapped = rotation === 90 || rotation === 270;
  for (let i = 1; i < steps; i++) {
    ctx.beginPath();
    if (!swapped) {
      const ty = sy + (sd * PPM * i) / steps;
      ctx.moveTo(sx, ty);
      ctx.lineTo(sx + w * PPM, ty);
    } else {
      const tx = sx + (w * PPM * i) / steps;
      ctx.moveTo(tx, sy);
      ctx.lineTo(tx, sy + sd * PPM);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export const FURNITURE_HIT_TOLERANCE = 0.12; // بالمتر — تسامح صغير للنقر قريب من حواف قطعة الأثاث

// بعد فعّال (عرض/عمق) لقطعة أثاث حسب دورانها — 90/270 بتبادل العرض والعمق (بلا حاجة لمثلثات
// بما إنه الدوران دايماً مضاعف 90°)
/**
 * @param {string} kind
 * @param {number} rotation
 * @returns {{ w: number, d: number }}
 */
export function furnitureFootprint(kind, rotation) {
  const k = FURNITURE_KINDS[kind];
  if (!k) return { w: 0.5, d: 0.5 };
  const swapped = rotation === 90 || rotation === 270;
  return { w: swapped ? k.d : k.w, d: swapped ? k.w : k.d };
}

// بيلاقي أقرب قطعة أثاث موجودة لنقطة نقر معيّنة، لتحديدها (نقل/تدوير/حذف)
/**
 * @param {Pick<Room, "id"|"gx"|"gy"|"furniture">[]} rooms
 * @param {number} cx
 * @param {number} cy
 * @returns {{ dist: number, roomId: string, id: string, kind: string, x: number, y: number, rotation: number } | null}
 */
export function hitTestFurniture(rooms, cx, cy) {
  let best = null;
  rooms.forEach((r) => {
    (r.furniture || []).forEach((f) => {
      const { w, d } = furnitureFootprint(f.kind, f.rotation || 0);
      const ax0 = r.gx + f.x - w / 2, ax1 = r.gx + f.x + w / 2;
      const az0 = r.gy + f.y - d / 2, az1 = r.gy + f.y + d / 2;
      const dx = Math.max(ax0 - cx, 0, cx - ax1);
      const dz = Math.max(az0 - cy, 0, cy - az1);
      const dist = Math.hypot(dx, dz);
      if (!best || dist < best.dist) best = { dist, roomId: r.id, id: f.id, kind: f.kind, x: f.x, y: f.y, rotation: f.rotation || 0 };
    });
  });
  if (!best || best.dist > FURNITURE_HIT_TOLERANCE) return null;
  return best;
}

// اختبار نقطة-داخل-مضلع (ray casting قياسي) — لازم لاحتواء الأثاث بغرفة حرة الشكل بدل
// احتواء مستطيل بسيط. points بإحداثيات مطلقة بالمتر (نفس نظام room.points)
/**
 * @param {Point[]} points
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function pointInPolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x, yi = points[i].y;
    const xj = points[j].x, yj = points[j].y;
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

// بيلاقي الغرفة يلي جوّاها نقطة معيّنة (احتواء صارم، مش أقرب غرفة) لوضع قطعة أثاث فيها،
// بيحصر موضعها جوّا حدود الغرفة، ويرفض لو بتتراكب مع قطعة موجودة أصلاً (باستثناء excludeId
// أثناء النقل) أو لو القطعة أكبر من الغرفة
/**
 * @param {Pick<Room, "id"|"gx"|"gy"|"gw"|"gh"|"points"|"furniture">[]} rooms
 * @param {number} cx
 * @param {number} cy
 * @param {string} kind
 * @param {string} [excludeId]
 * @returns {{ roomId: string, x: number, y: number } | null}
 */
export function hitTestRoomForFurniture(rooms, cx, cy, kind, excludeId) {
  const room = rooms.find((r) => (r.points ? pointInPolygon(r.points, cx, cy) : cx >= r.gx && cx <= r.gx + r.gw && cy >= r.gy && cy <= r.gy + r.gh));
  if (!room) return null;
  const { w, d } = furnitureFootprint(kind, 0);

  let x, y;
  if (room.points) {
    // بلا حصر جوّا حدود الغرفة (نفس الحصر البسيط للمستطيل) — تحديد شكل مضلع حر دقيق أصعب
    // بكتير (بيحتاج inset هندسي)؛ قرار الإصدار الأول: المركز لازم يكون جوّا الشكل بس، مو
    // القطعة كاملها، فقطعة قريبة من جدار مايل ممكن تلامسه بصرياً — قيد موثّق
    x = cx - room.gx;
    y = cy - room.gy;
  } else {
    if (room.gw < w || room.gh < d) return null;
    const half_w = w / 2, half_d = d / 2;
    x = clamp(cx - room.gx, half_w, room.gw - half_w);
    y = clamp(cy - room.gy, half_d, room.gh - half_d);
  }

  const half_w = w / 2, half_d = d / 2;
  const ax0 = x - half_w, ax1 = x + half_w, ay0 = y - half_d, ay1 = y + half_d;
  const overlaps = (room.furniture || []).some((f) => {
    if (f.id === excludeId) return false;
    const fp = furnitureFootprint(f.kind, f.rotation || 0);
    const fx0 = f.x - fp.w / 2, fx1 = f.x + fp.w / 2, fy0 = f.y - fp.d / 2, fy1 = f.y + fp.d / 2;
    return ax0 < fx1 && ax1 > fx0 && ay0 < fy1 && ay1 > fy0;
  });
  if (overlaps) return null;

  return { roomId: room.id, x, y };
}

export const STAIR_HIT_TOLERANCE = 0.15; // بالمتر — تسامح النقر على علامة سلم موجودة

// فرق ارتفاع القاعدة (Y) بين طابق وياللي فوقه مباشرة — نفس منطق computeFloorBaseYMap
// المستخدم بالبناء ثلاثي الأبعاد، مطلوب هون لحساب طول مسار السلم بالمخطط 2D
/**
 * @param {Pick<Room, "floor"|"wall_height">[]} rooms
 * @param {number} floor
 * @param {number} projectWallHeight
 * @returns {number}
 */
export function floorToFloorHeight(rooms, floor, projectWallHeight) {
  const map = computeFloorBaseYMap(rooms, projectWallHeight, floor + 1);
  return map.get(floor + 1) - map.get(floor);
}

// بعد فعّال (عرض/طول) لمساحة سلم حسب دورانه — نفس منطق furnitureFootprint بالضبط
/**
 * @param {number} floorToFloorH
 * @param {number} rotation
 * @param {number} [width]
 * @returns {{ w: number, d: number }}
 */
export function stairEffectiveFootprint(floorToFloorH, rotation, width) {
  const { w, d } = stairFootprint(floorToFloorH, width);
  const swapped = rotation === 90 || rotation === 270;
  return { w: swapped ? d : w, d: swapped ? w : d };
}

// بيلاقي أقرب سلم موجود (بنفس الطابق) لنقطة نقر معيّنة، لتحديده (نقل/تدوير/حذف)
/**
 * @param {Stair[]} stairsForFloor
 * @param {Pick<Room, "floor"|"wall_height">[]} rooms
 * @param {number} projectWallHeight
 * @param {number} cx
 * @param {number} cy
 * @returns {{ dist: number, id: string, floor: number, x: number, y: number, rotation: number } | null}
 */
export function hitTestStairs(stairsForFloor, rooms, projectWallHeight, cx, cy) {
  let best = null;
  stairsForFloor.forEach((s) => {
    const h = floorToFloorHeight(rooms, s.floor ?? 0, projectWallHeight);
    const rotation = s.rotation || 0;
    const { w, d } = stairEffectiveFootprint(h, rotation, s.width);
    const ax0 = s.x - w / 2, ax1 = s.x + w / 2, ay0 = s.y - d / 2, ay1 = s.y + d / 2;
    const dx = Math.max(ax0 - cx, 0, cx - ax1);
    const dz = Math.max(ay0 - cy, 0, cy - ay1);
    const dist = Math.hypot(dx, dz);
    if (!best || dist < best.dist) best = { dist, id: s.id, floor: s.floor ?? 0, x: s.x, y: s.y, rotation, width: s.width };
  });
  if (!best || best.dist > STAIR_HIT_TOLERANCE) return null;
  return best;
}

// بيحصر موضع سلم جوّا حدود الشبكة كاملة (بعكس الأثاث، بلا حصر بغرفة — سلالم كتير خارجية)
/**
 * @param {number} gridW
 * @param {number} gridH
 * @param {number} cx
 * @param {number} cy
 * @param {number} floorToFloorH
 * @param {number} rotation
 * @param {number} [width]
 * @returns {{ x: number, y: number } | null}
 */
export function hitTestGridForStair(gridW, gridH, cx, cy, floorToFloorH, rotation, width) {
  const { w, d } = stairEffectiveFootprint(floorToFloorH, rotation, width);
  if (gridW < w || gridH < d) return null;
  const half_w = w / 2, half_d = d / 2;
  const x = clamp(cx, half_w, gridW - half_w);
  const y = clamp(cy, half_d, gridH - half_d);
  return { x, y };
}

// Footer strip height reserved below the grid for the ISO 7200-style
// title block (project/sheet identification is a standard requirement
// of real engineering drawings, not just this tool's own convention) and
// a graphic scale bar. A *graphic* bar — not a printed "1:100" ratio —
// stays accurate however the image is later resized or printed, since
// it's measured directly against the drawing rather than asserting a
// fixed reproduction scale this tool doesn't control.
const TITLE_BLOCK_H = 90;

// ISO 7200-style title block (project/drawing identification fields a
// real engineering drawing needs) plus a graphic scale bar, drawn across
// the footer strip TITLE_BLOCK_H reserves below the grid.
function drawTitleBlock(ctx, canvasWidth, gridBottomY, meta) {
  const t = meta.t || ((s) => s);
  const y0 = gridBottomY;
  ctx.strokeStyle = "#1A1A1D";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(0.5, y0 + 0.5, canvasWidth - 1, TITLE_BLOCK_H - 1);
  ctx.beginPath();
  ctx.moveTo(0, y0 + TITLE_BLOCK_H / 2);
  ctx.lineTo(canvasWidth, y0 + TITLE_BLOCK_H / 2);
  ctx.stroke();

  ctx.fillStyle = "#1A1A1D";
  ctx.textAlign = "start";
  ctx.font = "700 14px Tajawal, sans-serif";
  ctx.fillText(meta.projectName || t("Untitled Project"), 10, y0 + 20);
  ctx.font = "11px 'IBM Plex Mono', monospace";
  ctx.fillStyle = "#68686E";
  const standardLabel = meta.standard === "eu" ? "EU (DIN/EN)" : meta.standard === "uae" ? "UAE (DBC)" : "IRC (US)";
  const dateStr = new Date().toLocaleDateString();
  ctx.fillText(`${meta.floorLabel || ""}  ·  ${dateStr}  ·  ${t("Standard")}: ${standardLabel}`, 10, y0 + 36);
  ctx.fillText("Lamsa Engineers", 10, y0 + TITLE_BLOCK_H - 12);

  // Graphic scale bar — alternating black/white 1 m segments, labeled in
  // real-world meters, measured directly against the grid above it
  // (PPM = pixels per plan-meter) so it stays correct regardless of how
  // this image is later resized or printed.
  const barX0 = canvasWidth - 230;
  const barY = y0 + TITLE_BLOCK_H / 2 + 22;
  const segments = 5;
  for (let i = 0; i < segments; i++) {
    ctx.fillStyle = i % 2 === 0 ? "#1A1A1D" : "#FFFFFF";
    ctx.fillRect(barX0 + i * PPM, barY, PPM, 6);
  }
  ctx.strokeStyle = "#1A1A1D";
  ctx.lineWidth = 1;
  ctx.strokeRect(barX0, barY, segments * PPM, 6);
  ctx.fillStyle = "#1A1A1D";
  ctx.font = "10px 'IBM Plex Mono', monospace";
  ctx.textAlign = "center";
  for (let i = 0; i <= segments; i++) {
    ctx.fillText(String(i), barX0 + i * PPM, barY - 4);
  }
  ctx.fillText("m", barX0 + segments * PPM + 14, barY + 5);
  ctx.textAlign = "start";
}

// نسخة فاتحة (أبيض/رمادي) من رسم المخطط، مناسبة للطباعة/PDF بدل الثيم الغامق للتطبيق
/**
 * @param {Room[]} floorRoomsList
 * @param {number} gridW
 * @param {number} gridH
 * @param {{ projectName?: string, floorLabel?: string, standard?: string, t?: (s: string) => string }} [meta]
 * @returns {string} data URL (image/png)
 */
export function drawFloorPlanImage(floorRoomsList, gridW, gridH, meta = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = gridW * PPM;
  canvas.height = gridH * PPM + TITLE_BLOCK_H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let x = 0; x <= gridW; x++) {
    ctx.strokeStyle = x % 5 === 0 ? "#C7C7CC" : "#EDEDF0";
    ctx.lineWidth = x % 5 === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(x * PPM + 0.5, 0);
    ctx.lineTo(x * PPM + 0.5, gridH * PPM);
    ctx.stroke();
  }
  for (let y = 0; y <= gridH; y++) {
    ctx.strokeStyle = y % 5 === 0 ? "#C7C7CC" : "#EDEDF0";
    ctx.lineWidth = y % 5 === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(0, y * PPM + 0.5);
    ctx.lineTo(gridW * PPM, y * PPM + 0.5);
    ctx.stroke();
  }

  floorRoomsList.forEach((r) => {
    const x = r.gx * PPM, y = r.gy * PPM, rw = r.gw * PPM, rh = r.gh * PPM;

    if (r.points && r.points.length >= 3) {
      ctx.beginPath();
      r.points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x * PPM, p.y * PPM);
        else ctx.lineTo(p.x * PPM, p.y * PPM);
      });
      ctx.closePath();
      ctx.fillStyle = r.color + "25";
      ctx.fill();
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#1A1A1D";
      ctx.font = "700 13px Tajawal, sans-serif";
      ctx.fillText(r.name, x + 8, y + 20);
      ctx.fillStyle = "#68686E";
      ctx.font = "11px 'IBM Plex Mono', monospace";
      ctx.fillText(`${roomArea(r).toFixed(1)} m²`, x + 8, y + 36);
    } else {
      ctx.fillStyle = r.color + "25";
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, rw, rh);
      ctx.fillStyle = "#1A1A1D";
      ctx.font = "700 13px Tajawal, sans-serif";
      ctx.fillText(r.name, x + 8, y + 20);
      ctx.fillStyle = "#68686E";
      ctx.font = "11px 'IBM Plex Mono', monospace";
      ctx.fillText(`${r.gw.toFixed(1)} × ${r.gh.toFixed(1)} m`, x + 8, y + 36);
      drawRoomDimensions(ctx, r, { line: "#B45309", text: "#92400E" });
    }

    (r.openings || []).forEach((o) => {
      const width = resolveOpeningWidth(o);
      const m = openingMarkPoints(r, o, width);
      ctx.strokeStyle = o.kind === "door" ? "#8B5A2B" : "#0EA5E9";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(m.x1 * PPM, m.y1 * PPM);
      ctx.lineTo(m.x2 * PPM, m.y2 * PPM);
      ctx.stroke();
      drawDoorSwing(ctx, r, o, "#8B5A2B");
    });

    (r.furniture || []).forEach((f) => {
      const { w, d: fd } = furnitureFootprint(f.kind, f.rotation || 0);
      const fx = (r.gx + f.x - w / 2) * PPM, fy = (r.gy + f.y - fd / 2) * PPM;
      ctx.fillStyle = "#A9895C25";
      ctx.fillRect(fx, fy, w * PPM, fd * PPM);
      ctx.strokeStyle = "#A9895C";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(fx, fy, w * PPM, fd * PPM);
      ctx.fillStyle = "#1A1A1D";
      ctx.font = "10px Tajawal, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(FURNITURE_KINDS[f.kind]?.label || "", fx + (w * PPM) / 2, fy + (fd * PPM) / 2 + 3);
      ctx.textAlign = "start";
    });
  });

  drawTitleBlock(ctx, canvas.width, gridH * PPM, meta);

  return canvas.toDataURL("image/png");
}

// شريط الأدوات العائم (نقل/تدوير/حذف) بيظهر عادةً فوق العنصر المحدد — لو العنصر قريب من
// الحافة العليا للشبكة، الشريط بيصير خارج المنطقة المرئية (main عندها overflow-auto، ما
// بتقدر تتمرر لمساحة سالبة) فيضل مخفي عن المستخدم بلا أي طريقة يوصله. الحل: نقلب الشريط
// تحت العنصر بدل فوقه لو المساحة فوقه أقل من ارتفاعه التقريبي (بالبكسل)
export const TOOLBAR_H_PX = 56;
/**
 * @param {number} topAnchorM
 * @param {number} bottomAnchorM
 * @param {number} gridH
 * @returns {{ pct: number, flip: boolean }}
 */
export function toolbarPlacement(topAnchorM, bottomAnchorM, gridH) {
  const flip = topAnchorM * PPM < TOOLBAR_H_PX;
  const anchorM = flip ? bottomAnchorM : topAnchorM;
  return { pct: clamp((anchorM / gridH) * 100, 2, 98), flip };
}
