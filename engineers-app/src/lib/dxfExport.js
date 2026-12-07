// تصدير DXF (تنسيق تبادل الرسومات — بديل مفتوح ومتوافق فعلياً مع AutoCAD بدل DWG الثنائي
// المُغلق يلي بيحتاج SDK مُرخّص من Autodesk مش ممكن تضمينه هون؛ AutoCAD وكل برامج الـ CAD
// تقريباً بتفتح DXF مباشرة بلا أي تحويل). يبني ملف نصي ASCII/UTF-8 وفق مواصفة DXF القياسية،
// بمستوى AC1021 (AutoCAD 2007+) يدعم يونيكود (نصوص عربية) مباشرة بلا حاجة لترميز \U+ خاص.
//
// كل الهندسة تُحسب أولاً بالفراغ الأصلي للتطبيق (Y للأسفل، نفس نظام drawPlan)، بإعادة استخدام
// الدوال الجاهزة والمُختبرة من lib/planGeometry.js (openingMarkPoints, roomCentroid) بلا أي
// تعديل عليها — أضمن من "خداع" الدوال بغرفة معكوسة. الانعكاس لفراغ DXF (Y للأعلى، التقليد
// القياسي بملفات CAD) بيصير بخطوة أخيرة صريحة (flip) على كل نقطة قبل كتابتها، وبعدين أي حساب
// إضافي (زوايا فتح الباب، مضلعات الجدران) بيصير بفراغ DXF المُسطّح مباشرة — نفس المعادلات
// بالضبط، بس بلا أي حاجة للقلق بخصوص كيف الانعكاس بيأثر على الزوايا حسابياً
import {
  WALL_T, COLUMN_SIZE, roomArea, foundationFootprint, FOUNDATION_OVERHANG,
  miterExtension, dirBetween, isConvexVertex, polygonSignedArea, computeWallJoinExtensions,
  computeSharedBoundaries, computePolygonSharedBoundaries, sharedWallRanges, addPolygonSharedRanges,
  wallRangeKey, complementRanges, dedupeDoorShapes, openingRowToShape, ADJ_EPS, resolveOpeningWidth,
} from "./build3d";
import { openingMarkPoints, wallOpeningMarkPoints, roomCentroid, DIM_OFFSET, DIM_EXT, stairEffectiveFootprint, floorToFloorHeight, floorLabel } from "./planGeometry";
import { computeOpeningsSchedule, openingTagMap } from "./scheduleExport";

// ISO 13567 (CAD layer organization) / AIA CAD Layer Guidelines-style
// discipline-element names (e.g. "A-WALL" = Architectural discipline,
// Wall element; "S-FNDN" = Structural discipline, Foundation) instead of
// plain short names, so the file opens with standard, recognizable
// layers in any CAD program rather than this tool's own ad-hoc names.
const LAYERS = {
  "A-WALL": 7,
  "A-DOOR": 1,
  "A-GLAZ": 5,
  "A-ANNO-DIMS": 3,
  "A-ANNO-TEXT": 7,
  "A-STAIR": 8,
  "A-COLS": 2,
  "S-FNDN": 4,
  "A-ANNO-TTLB": 6,
};

function deg(rad) {
  let d = (rad * 180) / Math.PI;
  d = d % 360;
  if (d < 0) d += 360;
  return d;
}

function flip(p, xOffset) {
  return { x: p.x + xOffset, y: -p.y };
}

function dxfLine(entities, layer, p1, p2) {
  entities.push(`0\nLINE\n8\n${layer}\n10\n${p1.x}\n20\n${p1.y}\n30\n0.0\n11\n${p2.x}\n21\n${p2.y}\n31\n0.0`);
}

function dxfLwPolyline(entities, layer, points, closed) {
  const lines = ["0", "LWPOLYLINE", "8", layer, "90", String(points.length), "70", closed ? "1" : "0"];
  points.forEach((p) => { lines.push("10", String(p.x), "20", String(p.y)); });
  entities.push(lines.join("\n"));
}

function dxfArc(entities, layer, cx, cy, radius, startDeg, endDeg) {
  entities.push(`0\nARC\n8\n${layer}\n10\n${cx}\n20\n${cy}\n30\n0.0\n40\n${radius}\n50\n${startDeg}\n51\n${endDeg}`);
}

function dxfText(entities, layer, p, height, text, rotationDeg = 0) {
  const safe = String(text).replace(/[\r\n]+/g, " ");
  entities.push(`0\nTEXT\n8\n${layer}\n10\n${p.x}\n20\n${p.y}\n30\n0.0\n40\n${height}\n1\n${safe}\n50\n${rotationDeg}`);
}

// نفس خوارزمية "المشي بالمؤشر" المستخدمة بـ buildWall/buildAngledWallSegment (lib/build3d.js)
// لحساب أعمدة الجدار الصلبة حوالين الفتحات — نسخة مستقلة صغيرة هون (مو استيراد من build3d.js
// لتفادي سحب كل منطق Three.js)، بس نفس المنطق بالضبط
function wallPillars(openings, length) {
  const sorted = openings.slice().sort((a, b) => a.position - b.position);
  let cursor = 0;
  const pillars = [];
  sorted.forEach((o) => {
    const start = o.position - o.width / 2;
    const end = o.position + o.width / 2;
    if (start > cursor + 0.02) pillars.push([cursor, start]);
    cursor = Math.max(cursor, end);
  });
  if (cursor < length - 0.02) pillars.push([cursor, length]);
  return pillars;
}

// جدار مزدوج الخط (سماكة WALL_T حوالين خط منتصف الضلع) مقسّم لأعمدة صلبة حوالين الفتحات —
// نفس تمثيل الجدران المعياري بمخططات CAD المعمارية (بعكس خط واحد بسيط بيعبر فوق الأبواب)
function drawWallEdge(entities, p1, p2, openings, xOffset) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.02) return;
  const ux = dx / length, uy = dy / length;
  const nx = -uy, ny = ux;
  const half = WALL_T / 2;
  wallPillars(openings, length).forEach(([a, b]) => {
    const corners = [
      { x: p1.x + ux * a - nx * half, y: p1.y + uy * a - ny * half },
      { x: p1.x + ux * b - nx * half, y: p1.y + uy * b - ny * half },
      { x: p1.x + ux * b + nx * half, y: p1.y + uy * b + ny * half },
      { x: p1.x + ux * a + nx * half, y: p1.y + uy * a + ny * half },
    ].map((p) => flip(p, xOffset));
    dxfLwPolyline(entities, "A-WALL", corners, true);
  });
}

// Per-vertex miter extension for a free-form room's own edges — identical
// math to buildPolygonRoomShell's vertexExt in build3d.js (concave/reflex
// vertices excluded the same way, see isConvexVertex's docs there).
function polygonVertexExtensions(points) {
  const windingSign = Math.sign(polygonSignedArea(points)) || 1;
  return points.map((pt, i) => {
    const pPrev = points[(i - 1 + points.length) % points.length];
    const pNext = points[(i + 1) % points.length];
    if (!isConvexVertex(pPrev, pt, pNext, windingSign)) return 0;
    return miterExtension(dirBetween(pt, pPrev), dirBetween(pt, pNext));
  });
}

// قوس اتجاه فتح الباب — نفس معادلات drawDoorSwing (planGeometry.js) بالضبط، بس على نقاط
// مُسطّحة أصلاً لفراغ DXF (Y للأعلى) بدل نقاط الكانفاس (Y للأسفل)؛ نتيجة إعادة تطبيق نفس
// الخوارزمية على فراغ مختلف — أضمن رياضياً من محاولة "تحويل" زاوية محسوبة بفراغ تاني
// Small reference tag (D1, D2... / W1, W2...) next to an opening's mark —
// the same tag scheduleExport.js's computeOpeningsSchedule assigns that
// opening in the Door & Window Schedule table, so the two cross-reference
// each other the way a professional drawing set's schedule always does.
// Offset slightly off the opening's own line (perpendicular to it) so the
// label doesn't sit on top of the door arc / window line it's labeling.
function drawOpeningTagDxf(entities, p1, p2, tag) {
  if (!tag) return;
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
  dxfText(entities, "A-ANNO-TEXT", { x: midX + nx * 0.18, y: midY + ny * 0.18 }, 0.12, tag);
}

function drawDoorSwingDxf(entities, room, opening, xOffset, tag) {
  const m = openingMarkPoints(room, opening, resolveOpeningWidth(opening));
  const centroid = roomCentroid(room);
  const p1 = flip({ x: m.x1, y: m.y1 }, xOffset);
  const p2 = flip({ x: m.x2, y: m.y2 }, xOffset);
  const c = flip(centroid, xOffset);

  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;

  const n1 = { x: -dy / len, y: dx / len }, n2 = { x: dy / len, y: -dx / len };
  const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
  const toCenter = { x: c.x - midX, y: c.y - midY };
  const n = (n1.x * toCenter.x + n1.y * toCenter.y) >= 0 ? n1 : n2;

  const closedAngle = Math.atan2(dy, dx);
  const openAngle = Math.atan2(n.y, n.x);
  let diff = openAngle - closedAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff <= -Math.PI) diff += Math.PI * 2;
  const ccw = diff < 0; // نفس اصطلاح canvas ctx.arc: ccw=true يعني المسح باتجاه الزاوية المتناقصة

  // DXF ARC بيمسح دايماً باتجاه الزاوية المتزايدة (عكس عقارب الساعة) من البداية للنهاية —
  // لو ccw (مسح متناقص بمصطلح canvas) لازم نعكس ترتيب البداية/النهاية لنغطي نفس القوس فعلياً
  const startAngle = ccw ? openAngle : closedAngle;
  const endAngle = ccw ? closedAngle : openAngle;
  dxfArc(entities, "A-DOOR", p1.x, p1.y, len, deg(startAngle), deg(endAngle));

  const leafEnd = { x: p1.x + len * Math.cos(openAngle), y: p1.y + len * Math.sin(openAngle) };
  dxfLine(entities, "A-DOOR", p1, leafEnd);
  drawOpeningTagDxf(entities, p1, p2, tag);
}

function drawWindowMarkDxf(entities, room, opening, xOffset, tag) {
  const m = openingMarkPoints(room, opening, resolveOpeningWidth(opening));
  const p1 = flip({ x: m.x1, y: m.y1 }, xOffset);
  const p2 = flip({ x: m.x2, y: m.y2 }, xOffset);
  dxfLine(entities, "A-GLAZ", p1, p2);
  drawOpeningTagDxf(entities, p1, p2, tag);
}

// نسخة drawDoorSwingDxf/drawWindowMarkDxf لجدار منفرد (مو ضلع غرفة) — نفس الحسابات بالضبط
// بس على wallOpeningMarkPoints، وبلا مركز غرفة يحدد اتجاه فتح الباب (الجدار المنفرد ما إله
// "داخل"، فبيفتح دايماً لنفس الجهة n1 — نفس اصطلاح drawWallDoorSwing بـplanGeometry.js)
function drawWallDoorSwingDxf(entities, wall, opening, xOffset, tag) {
  const m = wallOpeningMarkPoints(wall, opening, resolveOpeningWidth(opening));
  const p1 = flip({ x: m.x1, y: m.y1 }, xOffset);
  const p2 = flip({ x: m.x2, y: m.y2 }, xOffset);

  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;

  const n = { x: -dy / len, y: dx / len };
  const closedAngle = Math.atan2(dy, dx);
  const openAngle = Math.atan2(n.y, n.x);
  let diff = openAngle - closedAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff <= -Math.PI) diff += Math.PI * 2;
  const ccw = diff < 0;

  const startAngle = ccw ? openAngle : closedAngle;
  const endAngle = ccw ? closedAngle : openAngle;
  dxfArc(entities, "A-DOOR", p1.x, p1.y, len, deg(startAngle), deg(endAngle));

  const leafEnd = { x: p1.x + len * Math.cos(openAngle), y: p1.y + len * Math.sin(openAngle) };
  dxfLine(entities, "A-DOOR", p1, leafEnd);
  drawOpeningTagDxf(entities, p1, p2, tag);
}

function drawWallWindowMarkDxf(entities, wall, opening, xOffset, tag) {
  const m = wallOpeningMarkPoints(wall, opening, resolveOpeningWidth(opening));
  const p1 = flip({ x: m.x1, y: m.y1 }, xOffset);
  const p2 = flip({ x: m.x2, y: m.y2 }, xOffset);
  dxfLine(entities, "A-GLAZ", p1, p2);
  drawOpeningTagDxf(entities, p1, p2, tag);
}

// خطوط قياس بأسلوب CAD حوالين كل ضلع — نفس هندسة drawRoomDimensions (planGeometry.js) بس
// بالمتر مباشرة (بلا PPM، مو رسم كانفاس)، ثم انعكاس كل نقطة لفراغ DXF
function drawRoomDimensionsDxf(entities, room, xOffset) {
  const { gx, gy, gw, gh } = room;
  const P = (x, y) => flip({ x, y }, xOffset);
  const line = (x1, y1, x2, y2) => dxfLine(entities, "A-ANNO-DIMS", P(x1, y1), P(x2, y2));

  const topY = gy - DIM_OFFSET;
  line(gx, gy, gx, topY - DIM_EXT);
  line(gx + gw, gy, gx + gw, topY - DIM_EXT);
  line(gx, topY, gx + gw, topY);
  dxfText(entities, "A-ANNO-DIMS", P(gx + gw / 2, topY - 0.1), 0.14, gw.toFixed(2));

  const bottomY = gy + gh + DIM_OFFSET;
  line(gx, gy + gh, gx, bottomY + DIM_EXT);
  line(gx + gw, gy + gh, gx + gw, bottomY + DIM_EXT);
  line(gx, bottomY, gx + gw, bottomY);
  dxfText(entities, "A-ANNO-DIMS", P(gx + gw / 2, bottomY + 0.15), 0.14, gw.toFixed(2));

  const leftX = gx - DIM_OFFSET;
  line(gx, gy, leftX - DIM_EXT, gy);
  line(gx, gy + gh, leftX - DIM_EXT, gy + gh);
  line(leftX, gy, leftX, gy + gh);
  dxfText(entities, "A-ANNO-DIMS", P(leftX - 0.1, gy + gh / 2), 0.14, gh.toFixed(2), 90);

  const rightX = gx + gw + DIM_OFFSET;
  line(gx + gw, gy, rightX + DIM_EXT, gy);
  line(gx + gw, gy + gh, rightX + DIM_EXT, gy + gh);
  line(rightX, gy, rightX, gy + gh);
  dxfText(entities, "A-ANNO-DIMS", P(rightX + 0.15, gy + gh / 2), 0.14, gh.toFixed(2), 90);
}

function drawRoomLabelDxf(entities, room, xOffset) {
  const anchor = room.points ? { x: Math.min(...room.points.map((p) => p.x)), y: Math.min(...room.points.map((p) => p.y)) } : { x: room.gx, y: room.gy };
  dxfText(entities, "A-ANNO-TEXT", flip({ x: anchor.x + 0.25, y: anchor.y + 0.5 }, xOffset), 0.22, room.name);
  dxfText(entities, "A-ANNO-TEXT", flip({ x: anchor.x + 0.25, y: anchor.y + 0.85 }, xOffset), 0.14, `${roomArea(room).toFixed(1)} m2`);
}

function drawStairsDxf(entities, allRooms, stairsForFloor, projectWallHeight, xOffset) {
  stairsForFloor.forEach((s) => {
    const h = floorToFloorHeight(allRooms, s.floor ?? 0, projectWallHeight);
    const rotation = s.rotation || 0;
    const { w, d } = stairEffectiveFootprint(h, rotation, s.width);
    const x0 = s.x - w / 2, x1 = s.x + w / 2, y0 = s.y - d / 2, y1 = s.y + d / 2;
    const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }].map((p) => flip(p, xOffset));
    dxfLwPolyline(entities, "A-STAIR", corners, true);

    const swapped = rotation === 90 || rotation === 270;
    const steps = 10; // تقريب بعدد ثابت معقول للدرجات — تفاصيل حساب numSteps الدقيق مو مهمة بمخطط CAD
    for (let i = 1; i < steps; i++) {
      if (!swapped) {
        const ty = y0 + (d * i) / steps;
        dxfLine(entities, "A-STAIR", flip({ x: x0, y: ty }, xOffset), flip({ x: x1, y: ty }, xOffset));
      } else {
        const tx = x0 + (w * i) / steps;
        dxfLine(entities, "A-STAIR", flip({ x: tx, y: y0 }, xOffset), flip({ x: tx, y: y1 }, xOffset));
      }
    }
  });
}

function drawColumnsDxf(entities, columnsForFloor, xOffset) {
  columnsForFloor.forEach((c) => {
    const size = c.size ?? COLUMN_SIZE;
    const half = size / 2;
    const x0 = c.x - half, x1 = c.x + half, y0 = c.y - half, y1 = c.y + half;
    const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }].map((p) => flip(p, xOffset));
    dxfLwPolyline(entities, "A-COLS", corners, true);
    // Diagonal cross — the standard CAD convention marking a solid
    // structural column so it reads clearly at any zoom level.
    dxfLine(entities, "A-COLS", flip({ x: x0, y: y0 }, xOffset), flip({ x: x1, y: y1 }, xOffset));
    dxfLine(entities, "A-COLS", flip({ x: x0, y: y1 }, xOffset), flip({ x: x1, y: y0 }, xOffset));
  });
}

// Same bounding-box footprint approximation build3d.js's 3D foundation
// slab uses (see its own comment — exact for a rectangular footprint,
// an honest approximation for anything more irregular), drawn as a
// dashed outline outside the ground-floor wall line, the standard CAD
// convention for a footing shown on a foundation plan.
function drawFoundationDxf(entities, allRooms, columnsForGroundFloor, xOffset) {
  const fp = foundationFootprint(allRooms, 0);
  if (fp) {
    const corners = [
      { x: fp.minX - FOUNDATION_OVERHANG, y: fp.minY - FOUNDATION_OVERHANG },
      { x: fp.maxX + FOUNDATION_OVERHANG, y: fp.minY - FOUNDATION_OVERHANG },
      { x: fp.maxX + FOUNDATION_OVERHANG, y: fp.maxY + FOUNDATION_OVERHANG },
      { x: fp.minX - FOUNDATION_OVERHANG, y: fp.maxY + FOUNDATION_OVERHANG },
    ].map((p) => flip(p, xOffset));
    dxfLwPolyline(entities, "S-FNDN", corners, true);
  }

  // Pad footing under each ground-floor column — same overhang convention
  // as the wall strip footing above.
  (columnsForGroundFloor || []).forEach((c) => {
    const size = c.size ?? COLUMN_SIZE;
    const half = size / 2 + FOUNDATION_OVERHANG;
    const padCorners = [
      { x: c.x - half, y: c.y - half },
      { x: c.x + half, y: c.y - half },
      { x: c.x + half, y: c.y + half },
      { x: c.x - half, y: c.y + half },
    ].map((p) => flip(p, xOffset));
    dxfLwPolyline(entities, "S-FNDN", padCorners, true);
  });
}

// ISO 7200-style title block (standard drawing-identification fields —
// title, standard/revision info, date, author) drawn once above the
// first floor's content, in the same plan-space/flip() coordinate
// system as everything else here — "above" in DXF's Y-up output means
// a more negative plan Y, since flip() inverts Y.
function drawTitleBlockDxf(entities, projectName, standard, t) {
  const x0 = 0, yTop = -1.2, w = 7, h = 3.3;
  const corners = [
    { x: x0, y: yTop }, { x: x0 + w, y: yTop }, { x: x0 + w, y: yTop - h }, { x: x0, y: yTop - h },
  ].map((p) => flip(p, 0));
  dxfLwPolyline(entities, "A-ANNO-TTLB", corners, true);
  dxfLine(entities, "A-ANNO-TTLB", flip({ x: x0, y: yTop - h / 2 }, 0), flip({ x: x0 + w, y: yTop - h / 2 }, 0));

  dxfText(entities, "A-ANNO-TTLB", flip({ x: x0 + 0.15, y: yTop - 0.55 }, 0), 0.32, projectName || "Untitled Project");
  const standardLabel = standard === "eu" ? "EU (DIN/EN)" : standard === "uae" ? "UAE (DBC)" : "IRC (US)";
  dxfText(
    entities, "A-ANNO-TTLB", flip({ x: x0 + 0.15, y: yTop - h / 2 - 0.5 }, 0), 0.16,
    `${t("Standard")}: ${standardLabel}   |   ${new Date().toLocaleDateString()}`
  );
  dxfText(entities, "A-ANNO-TTLB", flip({ x: x0 + 0.15, y: yTop - h + 0.4 }, 0), 0.16, "Lamsa Engineers");
}

// Standalone wall segments (not a room's own edges) — same double-line/
// thickness representation drawWallEdge already gives a room's wall,
// pillared around its own openings (doors/windows placed directly on
// this wall, not tied to any room) the same way. Each end is extended the
// same miter-join way the 3D viewport's rebuildGroup does — against
// another standalone wall sharing an endpoint, or against a room's own
// corner — whenever one was drawn to meet it there; an unconnected end
// keeps its flat cap.
function drawWallsDxf(entities, wallsForFloor, floorRooms, xOffset, tagMap) {
  const wallJoinExt = computeWallJoinExtensions(wallsForFloor, floorRooms);
  wallsForFloor.forEach((w) => {
    const { startExt, endExt } = wallJoinExt.get(w.id) || { startExt: 0, endExt: 0 };
    const dir = dirBetween({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 });
    const p1 = { x: w.x1 - dir.x * startExt, y: w.y1 - dir.y * startExt };
    const p2 = { x: w.x2 + dir.x * endExt, y: w.y2 + dir.y * endExt };
    const opens = (w.openings || []).map((o) => ({ position: o.position + startExt, width: resolveOpeningWidth(o) }));
    drawWallEdge(entities, p1, p2, opens, xOffset);
    (w.openings || []).forEach((o) => {
      if (o.kind === "door") drawWallDoorSwingDxf(entities, w, o, xOffset, tagMap.get(o.id));
      else drawWallWindowMarkDxf(entities, w, o, xOffset, tagMap.get(o.id));
    });
  });
}

// A shared wall between two touching rooms used to get drawn TWICE (once
// per room, each independently, since every room drew its own full 4/N
// edges with no notion of a neighbor) — overlapping double-line geometry
// in the DXF, and the exact "small overlap at a shared wall" the IFC
// exporter's own doc comment already names as a v1 limitation. Fixed the
// same way the 3D viewport's rebuildGroup already solves it: each room
// draws only the REMAINDER of its own edge (complementRanges, after
// subtracting the shared portion), and one merged wall is drawn once per
// actual shared boundary, with both rooms' doors kept (deduped) and
// windows dropped (a window can't be placed on a shared wall in the UI to
// begin with — hitTestWalls already prevents it — so this never discards
// a real opening, same invariant rebuildGroup relies on).
function rectRoomWallSegments(room, sharedRanges) {
  const half = WALL_T / 2;
  const { gx, gy, gw, gh } = room;
  const sides = [
    { wall: "top", trueFullLen: gw, p1: { x: gx, y: gy }, p2: { x: gx + gw, y: gy } },
    { wall: "bottom", trueFullLen: gw, p1: { x: gx, y: gy + gh }, p2: { x: gx + gw, y: gy + gh } },
    { wall: "left", trueFullLen: gh, p1: { x: gx, y: gy }, p2: { x: gx, y: gy + gh } },
    { wall: "right", trueFullLen: gh, p1: { x: gx + gw, y: gy }, p2: { x: gx + gw, y: gy + gh } },
  ];
  const segments = [];
  sides.forEach(({ wall, trueFullLen, p1, p2 }) => {
    const shared = sharedRanges.get(`${room.id}:${wall}`) || [];
    const remainder = complementRanges(shared, trueFullLen);
    const dir = dirBetween(p1, p2);
    remainder.forEach((seg) => {
      const leftExt = seg.start <= ADJ_EPS ? half : 0;
      const rightExt = seg.end >= trueFullLen - ADJ_EPS ? half : 0;
      const at = (d) => ({ x: p1.x + dir.x * d, y: p1.y + dir.y * d });
      segments.push({ wall, segStart: seg.start, segEnd: seg.end, leftExt, p1: at(seg.start - leftExt), p2: at(seg.end + rightExt) });
    });
  });
  return segments;
}

function buildFloorEntities(allRooms, floorRoomsList, stairsForFloor, columnsForFloor, wallsForFloor, wallHeight, xOffset, label, showDimensions, isGroundFloor, tagMap) {
  const entities = [];
  dxfText(entities, "A-ANNO-TEXT", flip({ x: 0, y: -0.7 }, xOffset), 0.35, label);

  const rectRoomsOnFloor = floorRoomsList.filter((r) => !r.points);
  const boundaries = computeSharedBoundaries(rectRoomsOnFloor);
  const polyBoundaries = computePolygonSharedBoundaries(floorRoomsList);
  const sharedRanges = addPolygonSharedRanges(sharedWallRanges(boundaries), polyBoundaries);

  floorRoomsList.forEach((room) => {
    if (room.points && room.points.length >= 3) {
      const n = room.points.length;
      const vertexExt = polygonVertexExtensions(room.points);
      for (let i = 0; i < n; i++) {
        const p1 = room.points[i], p2 = room.points[(i + 1) % n];
        const edgeLength = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const startExt = vertexExt[i], endExt = vertexExt[(i + 1) % n];
        const dir = dirBetween(p1, p2);

        const shared = sharedRanges.get(wallRangeKey(room.id, null, i)) || [];
        complementRanges(shared, edgeLength).forEach((seg) => {
          const leftExt = seg.start <= ADJ_EPS ? startExt : 0;
          const rightExt = seg.end >= edgeLength - ADJ_EPS ? endExt : 0;
          const at = (d) => ({ x: p1.x + dir.x * d, y: p1.y + dir.y * d });
          const opens = (room.openings || [])
            .filter((o) => o.edge_index === i)
            .filter((o) => o.position - resolveOpeningWidth(o) / 2 >= seg.start - 0.02 && o.position + resolveOpeningWidth(o) / 2 <= seg.end + 0.02)
            .map((o) => ({ position: o.position - seg.start + leftExt, width: resolveOpeningWidth(o) }));
          drawWallEdge(entities, at(seg.start - leftExt), at(seg.end + rightExt), opens, xOffset);
        });
      }
    } else {
      rectRoomWallSegments(room, sharedRanges).forEach(({ wall, segStart, segEnd, leftExt, p1, p2 }) => {
        const opens = (room.openings || [])
          .filter((o) => o.wall === wall)
          .filter((o) => o.position - resolveOpeningWidth(o) / 2 >= segStart - 0.02 && o.position + resolveOpeningWidth(o) / 2 <= segEnd + 0.02)
          .map((o) => ({ position: o.position - segStart + leftExt, width: resolveOpeningWidth(o) }));
        drawWallEdge(entities, p1, p2, opens, xOffset);
      });
      if (showDimensions) drawRoomDimensionsDxf(entities, room, xOffset);
    }

    (room.openings || []).forEach((o) => {
      if (o.kind === "door") drawDoorSwingDxf(entities, room, o, xOffset, tagMap.get(o.id));
      else drawWindowMarkDxf(entities, room, o, xOffset, tagMap.get(o.id));
    });

    drawRoomLabelDxf(entities, room, xOffset);
  });

  // One merged wall per shared boundary between two rect rooms — doors
  // from both rooms kept (deduped by position), windows excluded (see
  // rectRoomWallSegments' comment above).
  boundaries.forEach((bnd) => {
    const { room: ra, wall: wallA } = bnd.a;
    const { room: rb, wall: wallB } = bnd.b;
    const half = WALL_T / 2;
    const vertical = wallA === "left" || wallA === "right";
    const trueFullLenA = vertical ? ra.gh : ra.gw;
    const trueFullLenB = vertical ? rb.gh : rb.gw;
    const baseA = vertical ? ra.gy : ra.gx;
    const baseB = vertical ? rb.gy : rb.gx;
    const fixed = vertical ? (wallA === "right" ? ra.gx + ra.gw : ra.gx) : (wallA === "bottom" ? ra.gy + ra.gh : ra.gy);

    const ovStartLocal = bnd.start - baseA;
    const ovEndLocal = bnd.end - baseA;
    const leftExt = ovStartLocal <= ADJ_EPS ? half : 0;
    const rightExt = ovEndLocal >= trueFullLenA - ADJ_EPS ? half : 0;
    const p1 = vertical ? { x: fixed, y: bnd.start - leftExt } : { x: bnd.start - leftExt, y: fixed };
    const p2 = vertical ? { x: fixed, y: bnd.end + rightExt } : { x: bnd.end + rightExt, y: fixed };

    const doorsIn = (room, wall, base, trueFullLen) =>
      (room.openings || [])
        .filter((o) => o.wall === wall && o.kind === "door")
        .filter((o) => {
          const absCenter = base + Number(o.position);
          const w = resolveOpeningWidth(o);
          return absCenter - w / 2 >= bnd.start - 0.02 && absCenter + w / 2 <= bnd.end + 0.02;
        })
        .map((o) => {
          const shape = openingRowToShape(o, trueFullLen, wallHeight);
          return { ...shape, start: base + shape.start - bnd.start + leftExt };
        });

    const merged = dedupeDoorShapes([
      ...doorsIn(ra, wallA, baseA, trueFullLenA),
      ...doorsIn(rb, wallB, baseB, trueFullLenB),
    ]).map((s) => ({ position: s.start + s.width / 2, width: s.width }));

    drawWallEdge(entities, p1, p2, merged, xOffset);
  });

  // Same, for a shared boundary involving at least one free-form room —
  // bnd.p1/p2 are already the exact shared-segment endpoints in plan space.
  polyBoundaries.forEach((bnd) => {
    const half = WALL_T / 2;
    const doorsOn = (side, isB) =>
      (side.room.openings || [])
        .filter((o) => (side.edgeIndex != null ? o.edge_index === side.edgeIndex : o.wall === side.wall) && o.kind === "door")
        .map((o) => openingRowToShape(o, side.edgeLength, wallHeight))
        .filter((sh) => sh.start >= side.start - 0.02 && sh.start + sh.width <= side.end + 0.02)
        .map((sh) => ({
          ...sh,
          start: isB && bnd.flipped ? side.end - (sh.start + sh.width) : sh.start - side.start,
        }));

    const merged = dedupeDoorShapes([...doorsOn(bnd.a, false), ...doorsOn(bnd.b, true)])
      .map((s) => ({ position: s.start + s.width / 2, width: s.width }));

    drawWallEdge(entities, bnd.p1, bnd.p2, merged, xOffset);
  });

  drawStairsDxf(entities, allRooms, stairsForFloor, wallHeight, xOffset);
  drawColumnsDxf(entities, columnsForFloor, xOffset);
  drawWallsDxf(entities, wallsForFloor, floorRoomsList, xOffset, tagMap);
  if (isGroundFloor) drawFoundationDxf(entities, allRooms, columnsForFloor, xOffset);
  return entities;
}

// The Door & Window Schedule table itself, drawn once below every floor's
// plan — same tags drawOpeningTagDxf marked next to each opening above,
// so the plan and the table cross-reference each other the way a real
// drawing set's schedule sheet always does. startY is a plan-space Y
// already clear of every floor's own content (computed by the caller),
// so this never overlaps a room/wall/dimension line regardless of how
// many floors or how tall any of them are.
function drawScheduleTableDxf(entities, rows, startY, t) {
  if (!rows.length) return;
  const cols = [
    { x: 0, w: 1.0, key: "tag", label: t("Tag") },
    { x: 1.0, w: 1.6, key: "type", label: t("Type") },
    { x: 2.6, w: 3.0, key: "location", label: t("Location") },
    { x: 5.6, w: 1.4, key: "floor", label: t("Floor") },
    { x: 7.0, w: 1.4, key: "width", label: t("Width") },
    { x: 8.4, w: 1.4, key: "height", label: t("Height") },
  ];
  const rowH = 0.32;
  const P = (x, y) => flip({ x, y }, 0);

  dxfText(entities, "A-ANNO-TEXT", P(0, startY - 0.1), 0.3, t("Door & Window Schedule"));
  const headerY = startY + 0.5;
  cols.forEach((c) => dxfText(entities, "A-ANNO-TEXT", P(c.x, headerY), 0.16, c.label));
  dxfLine(entities, "A-ANNO-TEXT", P(0, headerY + 0.08), P(cols[cols.length - 1].x + cols[cols.length - 1].w, headerY + 0.08));

  rows.forEach((r, i) => {
    const y = headerY + rowH * (i + 1);
    const values = {
      tag: r.tag,
      type: r.kind === "door" ? t("Door") : t("Window"),
      location: r.location,
      floor: floorLabel(r.floor, t),
      width: `${r.width.toFixed(2)} m`,
      height: `${r.height.toFixed(2)} m`,
    };
    cols.forEach((c) => dxfText(entities, "A-ANNO-TEXT", P(c.x, y), 0.14, values[c.key]));
  });
}

// floorsMeta: [{floorNum, label, rooms}] — نفس شكل مصفوفة floors بدالة handlePrint بالضبط
export function exportFloorsToDxf(project, allRooms, floorsMeta, stairsList, columnsList, wallsList, wallHeight, showDimensions = true, standard = "irc", t = (s) => s) {
  const layerDefs = Object.entries(LAYERS)
    .map(([name, color]) => `0\nLAYER\n2\n${name}\n70\n0\n62\n${color}\n6\nCONTINUOUS`)
    .join("\n");

  const allEntities = [];
  drawTitleBlockDxf(allEntities, project?.name, standard, t);
  const tagMap = openingTagMap(allRooms, wallsList, wallHeight, t);
  let xOffset = 0;
  let maxYSeen = 0;
  const GUTTER = 3;
  floorsMeta.forEach((f) => {
    const stairsForFloor = stairsList.filter((s) => (s.floor ?? 0) === f.floorNum);
    const columnsForFloor = (columnsList || []).filter((c) => (c.floor ?? 0) === f.floorNum);
    const wallsForFloor = (wallsList || []).filter((w) => (w.floor ?? 0) === f.floorNum);
    allEntities.push(...buildFloorEntities(allRooms, f.rooms, stairsForFloor, columnsForFloor, wallsForFloor, wallHeight, xOffset, f.label, showDimensions, f.floorNum === 0, tagMap));
    const roomMaxX = f.rooms.map((r) => (r.points ? Math.max(...r.points.map((p) => p.x)) : r.gx + r.gw));
    const wallMaxX = wallsForFloor.map((w) => Math.max(w.x1, w.x2));
    const maxX = roomMaxX.length || wallMaxX.length ? Math.max(...roomMaxX, ...wallMaxX) : 10;
    xOffset += maxX + GUTTER;

    const roomMaxY = f.rooms.map((r) => (r.points ? Math.max(...r.points.map((p) => p.y)) : r.gy + r.gh));
    const wallMaxY = wallsForFloor.map((w) => Math.max(w.y1, w.y2));
    if (roomMaxY.length || wallMaxY.length) maxYSeen = Math.max(maxYSeen, ...roomMaxY, ...wallMaxY);
  });

  // The schedule table sits once, below every floor's plan (plan-space Y
  // grows downward, same convention drawRoomDimensionsDxf and the title
  // block already use), clear of the tallest floor's own content plus a
  // generous margin for its dimension lines/room labels.
  const scheduleRows = computeOpeningsSchedule(allRooms, wallsList, wallHeight, t);
  drawScheduleTableDxf(allEntities, scheduleRows, maxYSeen + 2, t);

  const header = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1021", "9", "$INSUNITS", "70", "6", "0", "ENDSEC"].join("\n");
  const tables = ["0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", String(Object.keys(LAYERS).length), layerDefs, "0", "ENDTAB", "0", "ENDSEC"].join("\n");
  const entitiesSection = ["0", "SECTION", "2", "ENTITIES", ...allEntities, "0", "ENDSEC"].join("\n");

  return [header, tables, entitiesSection, "0", "EOF"].join("\n") + "\n";
}
