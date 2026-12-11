import * as THREE from "three";
import { speckleAmplitude, paintMaterialPattern, adjustRoughness } from "./materials";

/** @typedef {import("./types").Room} Room */
/** @typedef {import("./types").Point} Point */
/** @typedef {import("./types").Stair} Stair */

/**
 * @param {Pick<Room, "gx"|"gy"|"gw"|"gh"|"floor"|"wall_height">[]} rooms
 * @param {number} [wallHeight]
 * @returns {{ x: number, z: number, radius: number, targetY: number }}
 */
export function computeCenter(rooms, wallHeight = 2.7, floorGap = 0, walls = []) {
  if (!rooms.length && !walls.length) return { x: 10, z: 8, radius: 12, targetY: 1 };
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, topFloor = 0;
  rooms.forEach((r) => {
    minX = Math.min(minX, r.gx); maxX = Math.max(maxX, r.gx + r.gw);
    minZ = Math.min(minZ, r.gy); maxZ = Math.max(maxZ, r.gy + r.gh);
    topFloor = Math.max(topFloor, r.floor ?? 0);
  });
  // A project with standalone walls but no rooms yet (or walls that extend
  // past every room's bounding box) still needs those walls inside the
  // framing box — otherwise the camera centers on an empty point and the
  // wall itself can sit outside view.
  walls.forEach((w) => {
    minX = Math.min(minX, w.x1, w.x2); maxX = Math.max(maxX, w.x1, w.x2);
    minZ = Math.min(minZ, w.y1, w.y2); maxZ = Math.max(maxZ, w.y1, w.y2);
    topFloor = Math.max(topFloor, w.floor ?? 0);
  });
  const floorBaseYMap = computeFloorBaseYMap(rooms, wallHeight, topFloor, floorGap);
  const topFloorHeight = rooms.find((r) => (r.floor ?? 0) === topFloor)?.wall_height ?? wallHeight;
  const buildingHeight = floorBaseYMap.get(topFloor) + topFloorHeight + ROOF_T;
  const footprintSpan = Math.max(maxX - minX, maxZ - minZ);
  return {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    radius: Math.max(footprintSpan, buildingHeight) * 1.5 + 4,
    targetY: Math.max(1, buildingHeight * 0.55),
  };
}

// مجموع تراكمي لارتفاع القاعدة (Y) لكل طابق — بيمشي على كل رقم طابق من 0 لأعلى طابق موجود
// (حتى لو فاضي بلا غرف، لنفس سلوك الفجوات القديم)، وياخذ ارتفاع كل طابق من أول غرفة فيه
// (room.wall_height لو محدد، وإلا الارتفاع الافتراضي للمشروع) — بيعمم floorNum * (h+ROOF_T)
// القديم (يفترض ارتفاع موحّد) لحالة ارتفاعات مختلفة لكل طابق. minTopFloor بيضمن الخريطة تغطي
// طابق معيّن حتى لو ما في غرف فيه أصلاً بعد (لازم للسلالم يلي بتوصل لطابق فوق أعلى طابق مرسوم)
/**
 * @param {Pick<Room, "floor"|"wall_height">[]} rooms
 * @param {number} defaultWallHeight
 * @param {number} [minTopFloor]
 * @param {number} [floorGap] فراغ إضافي بالمتر بين كل طابق ويلي فوقه — لعرض "بيت الدمية"
 *   بمبنى متعدد الطوابق (بلاطة الطابق الأعلى بتحجب الطابق تحتها تماماً من فوق). صفر =
 *   البناء الطبيعي الملتصق. **كل شي بالمشهد بيقرأ موضعه من هالخريطة** (جدران، أرضيات،
 *   أثاث، سلالم) — فتغيير رقم واحد هون بيفصل الطوابق كلها متسقة بلا أي كود تاني
 * @returns {Map<number, number>}
 */
export function computeFloorBaseYMap(rooms, defaultWallHeight, minTopFloor = 0, floorGap = 0) {
  const topFloor = Math.max(minTopFloor, 0, ...rooms.map((r) => r.floor ?? 0));
  const map = new Map();
  let cumulative = 0;
  for (let f = 0; f <= topFloor; f++) {
    map.set(f, cumulative);
    const roomOnFloor = rooms.find((r) => (r.floor ?? 0) === f);
    const h = roomOnFloor?.wall_height ?? defaultWallHeight;
    cumulative += h + ROOF_T + floorGap;
  }
  return map;
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

// مساحة الغرفة — صيغة الحذاء (shoelace) للغرف الحرة (points)، وإلا gw*gh العادية.
// gx/gy/gw/gh تضل دايماً مربط إحاطة صحيح حتى للغرف الحرة (يُحسب عند الإنشاء)، فمصدر
// وحيد هون بيكفي بدل تكرار هاد الشرط بكل مكان بيحتاج المساحة الفعلية
/**
 * @param {{ points?: Point[], gw?: number, gh?: number, [key: string]: any }} room
 * @returns {number}
 */
export function roomArea(room) {
  if (room.points && room.points.length >= 3) {
    const pts = room.points;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      sum += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(sum) / 2;
  }
  return room.gw * room.gh;
}

// Bounding box of every room on one floor (both rect and free-form rooms'
// own gx/gy/gw/gh bounding box, which createRectRoom/createPolygonRoom
// always keep accurate — see projectStore.js). Used as the building's
// ground-floor footprint for the foundation slab: a true footing would
// trace the actual exterior wall outline, but for an L-shaped or
// otherwise non-rectangular footprint that's a polygon-union problem this
// tool doesn't solve — the bounding box is an honest, simple
// approximation that's exact for the common rectangular-footprint case.
/**
 * @param {Room[]} rooms
 * @param {number} floorNum
 * @returns {{minX:number,minY:number,maxX:number,maxY:number}|null}
 */
export function foundationFootprint(rooms, floorNum) {
  const floorRooms = rooms.filter((r) => (r.floor ?? 0) === floorNum);
  if (!floorRooms.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  floorRooms.forEach((r) => {
    minX = Math.min(minX, r.gx);
    minY = Math.min(minY, r.gy);
    maxX = Math.max(maxX, r.gx + r.gw);
    maxY = Math.max(maxY, r.gy + r.gh);
  });
  return { minX, minY, maxX, maxY };
}

// Default dimensions (meters), grounded in common international building
// code ranges (IBC/IRC, Eurocode) rather than arbitrary numbers — an
// engineer can still override any of these per-room/opening, these are
// just the sensible starting values the editor draws with.
export const WALL_T = 0.15;    // interior partition wall: typically 0.10-0.15 m
export const DOOR_W = 0.9;     // standard interior door: typically 0.8-0.9 m
export const DOOR_H = 2.05;    // standard interior door: typically 2.0-2.1 m
export const WIN_W = 0.9;      // standard window width: commonly ~0.9 m
export const WIN_SILL = 0.9;   // standard window sill height off the floor
// Resolves an actual opening instance's real width — its own o.width when set
// (picked from openingTypes.js's size-presets catalog, or typed freely), else
// the DOOR_W/WIN_W default above for an opening predating that catalog. Every
// place that needs a SPECIFIC opening's width (as opposed to a placement
// candidate's default width, before any opening object exists yet) goes
// through this one function, so a resized door/window renders, exports, and
// hit-tests consistently everywhere.
export function resolveOpeningWidth(o) {
  return o.width ?? (o.kind === "door" ? DOOR_W : WIN_W);
}
// Structural columns: no single standard size exists (it's the structural
// engineer's own calculation based on load/span), so this is just a
// reasonable residential default in the common 0.2-0.4 m range — always
// overridable per column.
export const COLUMN_SIZE = 0.3;
// Foundation footing: IRC Table R403.1 sets minimum footing WIDTH by
// soil bearing capacity and number of stories (e.g. 12 in / 0.3 m for a
// 1-story light-frame house on 2000 psf soil) rather than one fixed
// number — this is a representative visual default for a typical
// residential footing, not a load calculation, and the footing is drawn
// as a simple slab projecting beyond the building's ground-floor
// footprint rather than a true geotechnical section.
export const FOUNDATION_OVERHANG = 0.3; // m, how far the footing extends beyond the exterior wall line
export const FOUNDATION_DEPTH = 0.4;    // m, visual slab thickness below the ground floor
const WIN_MARGIN = 0.4;
const WIN_MIN_GAP = 0.6;
export const ROOF_T = 0.18;
const ROOF_OVERHANG = 0.22;
const PARAPET_H = 0.35;
const ROOF_PITCH = (28 * Math.PI) / 180; // زاوية ميل السقف الجملوني — قيمة سكنية معيارية معقولة، ثابتة (نفس فلسفة PARAPET_H/ROOF_OVERHANG بلا تحكم بواجهة الإصدار الأول)

// جدران أول شي، بعدين السقف "يحط" فوقها، وبالآخر الأبواب والنوافذ تاخذ مكانها، وبالنهاية الأثاث
const WALL_DELAY = 0;
const ROOF_DELAY = 0.55;
const FIXTURE_DELAY = 0.75;
const FURNITURE_DELAY = 0.85;

// كتالوج الأثاث الجاهز — أبعاد كل قطعة (w على المحور المحلي x، d على المحور المحلي z) قبل أي دوران،
// و category لتجميعها بواجهة الاختيار حسب نوع الفراغ (نفس تصنيف المخططات المعمارية الاحترافية).
// مصدر وحيد للأبعاد يشترك فيه بناء ثلاثي الأبعاد (build3d.js) وتفاعل المخطط 2D (ArchitectStudio.jsx)
export const FURNITURE_KINDS = {
  bed: { label: "سرير", w: 1.6, d: 2.0, category: "غرفة نوم" },
  wardrobe: { label: "خزانة", w: 1.2, d: 0.6, category: "غرفة نوم" },
  nightstand: { label: "كومودينو", w: 0.45, d: 0.4, category: "غرفة نوم" },
  sofa: { label: "أريكة", w: 1.8, d: 0.85, category: "صالة" },
  armchair: { label: "كرسي بذراعين", w: 0.75, d: 0.75, category: "صالة" },
  tv_unit: { label: "وحدة تلفزيون", w: 1.4, d: 0.4, category: "صالة" },
  dining_table: { label: "طاولة سفرة", w: 1.6, d: 0.9, category: "صالة" },
  table: { label: "طاولة", w: 1.4, d: 0.8, category: "عام" },
  chair: { label: "كرسي", w: 0.45, d: 0.45, category: "عام" },
  toilet: { label: "مرحاض", w: 0.4, d: 0.65, category: "حمام" },
  bathtub: { label: "بانيو", w: 1.7, d: 0.75, category: "حمام" },
  shower: { label: "كابينة دش", w: 0.9, d: 0.9, category: "حمام" },
  sink: { label: "مغسلة حمام", w: 0.9, d: 0.55, category: "حمام" },
  kitchen_counter: { label: "كاونتر مطبخ", w: 2.0, d: 0.6, category: "مطبخ" },
  stove: { label: "موقد", w: 0.6, d: 0.6, category: "مطبخ" },
  fridge: { label: "ثلاجة", w: 0.7, d: 0.7, category: "مطبخ" },
  desk: { label: "مكتب", w: 1.2, d: 0.6, category: "مكتب" },
  bookshelf: { label: "مكتبة", w: 0.9, d: 0.3, category: "مكتب" },
};

function makeSpeckleTexture(hex, kind, material = "plaster") {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const base = new THREE.Color(hex);
  const hexStr = `#${base.getHexString()}`;
  ctx.fillStyle = hexStr;
  ctx.fillRect(0, 0, size, size);

  const amplitude = speckleAmplitude(kind, material);
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (Math.random() - 0.5) * amplitude;
    data[i] = clamp(data[i] + n, 0, 255);
    data[i + 1] = clamp(data[i + 1] + n, 0, 255);
    data[i + 2] = clamp(data[i + 2] + n, 0, 255);
  }
  ctx.putImageData(imgData, 0, 0);

  paintMaterialPattern(ctx, hexStr, material, size);

  if (kind === "roof" && material === "plaster") {
    ctx.strokeStyle = "rgba(0,0,0,0.12)";
    ctx.lineWidth = 1;
    for (let y = 0; y <= size; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(size, y + 0.5);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function getBaseTexture(textureCache, hex, kind, material = "plaster") {
  const key = `${kind}:${material}:${hex}`;
  let tex = textureCache.get(key);
  if (!tex) {
    tex = makeSpeckleTexture(hex, kind, material);
    textureCache.set(key, tex);
  }
  return tex;
}

// خريطة انعكاس (normal map) لقوام الجدران بس — نتوءات دقيقة (لون مستقل، بلا علاقة بـ hex
// الجدار) بيلاقيها العين بس عند تكبير قريب. ارتفاع عشوائي مُنعّم (box blur) بعدين تحويله
// لاتجاه سطح عبر فروق محدودة (finite differences) بمحاور x/y — نفس فكرة sobel المبسّطة،
// مُشفّرة بصيغة RGB القياسية لخرائط الانعكاس (tangent-space)
function makeWallNormalTexture() {
  const size = 128;
  const height = new Float32Array(size * size);
  for (let i = 0; i < height.length; i++) height[i] = Math.random();

  const blurred = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = (x + dx + size) % size, ny = (y + dy + size) % size;
          sum += height[ny * size + nx];
        }
      }
      blurred[y * size + x] = sum / 9;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;
  const strength = 1.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = blurred[y * size + ((x - 1 + size) % size)];
      const r = blurred[y * size + ((x + 1) % size)];
      const u = blurred[((y - 1 + size) % size) * size + x];
      const d = blurred[((y + 1) % size) * size + x];
      let nx = (l - r) * strength;
      let ny = (u - d) * strength;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const idx = (y * size + x) * 4;
      data[idx] = ((nx / len) * 0.5 + 0.5) * 255;
      data[idx + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      data[idx + 2] = ((nz / len) * 0.5 + 0.5) * 255;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function getWallNormalTexture(textureCache) {
  const key = "normal:wall";
  let tex = textureCache.get(key);
  if (!tex) {
    tex = makeWallNormalTexture();
    textureCache.set(key, tex);
  }
  return tex;
}

function texturedMaterial(textureCache, hex, kind, segW, segH, roughness, material = "plaster") {
  const base = getBaseTexture(textureCache, hex, kind, material);
  const tex = base.clone();
  tex.needsUpdate = true;
  const repeatUnit = 1.2;
  const repeatX = Math.max(1, Math.round(segW / repeatUnit));
  const repeatY = Math.max(1, Math.round(segH / repeatUnit));
  tex.repeat.set(repeatX, repeatY);

  const params = { map: tex, roughness: adjustRoughness(material, roughness) };
  if (kind === "wall") {
    const normalMap = getWallNormalTexture(textureCache).clone();
    normalMap.needsUpdate = true;
    normalMap.repeat.set(repeatX, repeatY);
    params.normalMap = normalMap;
    params.normalScale = new THREE.Vector2(0.5, 0.5);
  }
  return new THREE.MeshStandardMaterial(params);
}

function addGrowBox(group, animState, w, h, d, x, bottomY, z, material, delay) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(w, 0.03), Math.max(h, 0.03), Math.max(d, 0.03)),
    material
  );
  mesh.position.set(x, bottomY + h / 2, z);
  mesh.scale.y = 0.001;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  animState.meshes.push({ mesh, height: h, baseY: bottomY, delay });
  return mesh;
}

// نافذة أو نافذتين حسب طول الجدار، أو باب بالمنتصف — بدون أي بيانات إضافية بقاعدة البيانات
function computeWallOpenings(wallLength, wallHeight, isDoorWall) {
  if (isDoorWall) {
    if (wallLength <= DOOR_W + 0.4) return [];
    const start = (wallLength - DOOR_W) / 2;
    return [{ start, width: DOOR_W, sill: 0, openH: DOOR_H, isDoor: true }];
  }

  const openH = clamp(1.3, 0.3, wallHeight - WIN_SILL - 0.25);
  if (openH <= 0.3) return [];

  const usable = wallLength - 2 * WIN_MARGIN;
  let count = 0;
  if (usable >= 2 * WIN_W + WIN_MIN_GAP) count = 2;
  else if (usable >= WIN_W) count = 1;
  if (count === 0) return [];

  const totalW = count * WIN_W + (count - 1) * WIN_MIN_GAP;
  const startAll = (wallLength - totalW) / 2;
  const openings = [];
  for (let i = 0; i < count; i++) {
    openings.push({
      start: startAll + i * (WIN_W + WIN_MIN_GAP),
      width: WIN_W,
      sill: WIN_SILL,
      openH,
      isDoor: false,
    });
  }
  return openings;
}

export const ADJ_EPS = 1e-6;
const near = (a, b) => Math.abs(a - b) < ADJ_EPS;
const OVERLAP_EPS = 0.01; // بالمتر — حد أدنى لطول تراكب يستاهل جدار مشترك (يستبعد التلامس بزاوية بس)

/**
 * @typedef {Pick<Room, "id"|"floor"|"gx"|"gy"|"gw"|"gh"|"wall_height"|"wall_color"|"wall_material">} BoundaryRoom
 * @typedef {Object} SharedBoundary
 * @property {{ room: BoundaryRoom, wall: "top"|"bottom"|"left"|"right" }} a
 * @property {{ room: BoundaryRoom, wall: "top"|"bottom"|"left"|"right" }} b
 * @property {number} start
 * @property {number} end
 */

// بيلاقي كل زوج غرف (بنفس الطابق) بينهم تلامس على ضلع (بغض النظر عن تطابق الطول) —
// وبيرجع فترة التراكب الفعلية بينهم (بإحداثيات مطلقة) عشان يُبنى جدار مشترك بس على الجزء المتراكب
/**
 * @param {BoundaryRoom[]} rooms
 * @returns {SharedBoundary[]}
 */
export function computeSharedBoundaries(rooms) {
  const out = [];
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i], af = a.floor ?? 0;
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j];
      if ((b.floor ?? 0) !== af) continue;

      if (near(b.gx, a.gx + a.gw) || near(a.gx, b.gx + b.gw)) {
        const ovStart = Math.max(a.gy, b.gy);
        const ovEnd = Math.min(a.gy + a.gh, b.gy + b.gh);
        if (ovEnd - ovStart > OVERLAP_EPS) {
          if (near(b.gx, a.gx + a.gw)) {
            out.push({ a: { room: a, wall: "right" }, b: { room: b, wall: "left" }, start: ovStart, end: ovEnd });
          } else {
            out.push({ a: { room: a, wall: "left" }, b: { room: b, wall: "right" }, start: ovStart, end: ovEnd });
          }
        }
      }

      if (near(b.gy, a.gy + a.gh) || near(a.gy, b.gy + b.gh)) {
        const ovStart = Math.max(a.gx, b.gx);
        const ovEnd = Math.min(a.gx + a.gw, b.gx + b.gw);
        if (ovEnd - ovStart > OVERLAP_EPS) {
          if (near(b.gy, a.gy + a.gh)) {
            out.push({ a: { room: a, wall: "bottom" }, b: { room: b, wall: "top" }, start: ovStart, end: ovEnd });
          } else {
            out.push({ a: { room: a, wall: "top" }, b: { room: b, wall: "bottom" }, start: ovStart, end: ovEnd });
          }
        }
      }
    }
  }
  return out;
}

// دمج فترات محلية متراكبة/متجاورة على نفس ضلع الغرفة (ممكن يلمسها أكتر من جار وحد)
function mergeLocalRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = ranges.slice().sort((a, b) => a.start - b.start);
  const out = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i], last = out[out.length - 1];
    if (cur.start <= last.end + ADJ_EPS) last.end = Math.max(last.end, cur.end);
    else out.push({ ...cur });
  }
  return out;
}

// الأجزاء المتبقية من [0, fullLen] بعد طرح الفترات المشتركة (المدموجة مسبقاً) — نفس نمط
// تتبع cursor المستخدم بالأسفل جوا buildWall لبناء الأعمدة حوالين فتحات الأبواب/النوافذ
export function complementRanges(mergedRanges, fullLen, minSeg = 0.02) {
  const out = [];
  let cursor = 0;
  mergedRanges.forEach((r) => {
    if (r.start > cursor + minSeg) out.push({ start: cursor, end: r.start });
    cursor = Math.max(cursor, r.end);
  });
  if (fullLen > cursor + minSeg) out.push({ start: cursor, end: fullLen });
  return out;
}

// خريطة "room-id:wall" → فترات محلية مشتركة (بإحداثي الغرفة، نفس مرجع rawPosition/position) —
// تفيد لبناء الجزء المتبقي بس من كل جدار، وللتحقق (بالواجهة) هل موضع معيّن على الجدار مشترك
/**
 * @param {SharedBoundary[]} boundaries
 * @returns {Map<string, {start: number, end: number}[]>}
 */
export function sharedWallRanges(boundaries) {
  const raw = new Map();
  const add = (roomId, wall, start, end) => {
    const key = `${roomId}:${wall}`;
    if (!raw.has(key)) raw.set(key, []);
    raw.get(key).push({ start, end });
  };
  boundaries.forEach((bnd) => {
    const { room: ra, wall: wallA } = bnd.a;
    const { room: rb, wall: wallB } = bnd.b;
    const baseA = (wallA === "left" || wallA === "right") ? ra.gy : ra.gx;
    const baseB = (wallB === "left" || wallB === "right") ? rb.gy : rb.gx;
    add(ra.id, wallA, bnd.start - baseA, bnd.end - baseA);
    add(rb.id, wallB, bnd.start - baseB, bnd.end - baseB);
  });
  const out = new Map();
  raw.forEach((ranges, key) => out.set(key, mergeLocalRanges(ranges)));
  return out;
}

// ====== جدران مشتركة تشمل الغرف الحرة الشكل ======
// المسار المستطيل فوق بيقارن محاور متعامدة (x مع x، y مع y) — ما بينفع لضلع مايل بزاوية
// عشوائية. المسار هون عام: كل غرفة (حرة أو مستطيلة) بتتحوّل لقائمة قطع مستقيمة موجّهة،
// وأي ضلعين من غرفتين مختلفتين بينفحصوا كقطعتين: نفس الاستقامة + تراكب فعلي بالطول.
//
// **ليش مسار منفصل بدل استبدال المسار المستطيل**: المسار المستطيل مُختبَر وشغّال (بما فيه
// تمديد نصف السماكة عند الزوايا الحقيقية، وخصمه بجدول الكميات)، وإعادة كتابته إلها مخاطرة
// انحدار حقيقية بلا أي مكسب للمستخدم. فالمسار الجديد بيغطي **بس** الأزواج يلي على الأقل
// وحدة منهم غرفة حرة (حر↔حر وحر↔مستطيل)، ومستطيل↔مستطيل بيضل حصرياً للمسار القديم —
// فما في ولا حد بينبنى مرتين ولا بينخصم مرتين.
export const EDGE_COLLINEAR_EPS = 0.02; // بالمتر — أقصى انحراف عمودي بين ضلعين ليُعتبروا نفس الجدار

/**
 * مفتاح موحّد لضلع بخريطة الفترات المشتركة — جدار مستطيل مسمّى أو ضلع شكل حر مرقّم.
 * @param {string} roomId
 * @param {string|null|undefined} wall
 * @param {number|null|undefined} edgeIndex
 * @returns {string}
 */
export function wallRangeKey(roomId, wall, edgeIndex) {
  return edgeIndex != null ? `${roomId}:edge:${edgeIndex}` : `${roomId}:${wall}`;
}

/**
 * @typedef {Object} RoomEdge
 * @property {any} room
 * @property {"top"|"bottom"|"left"|"right"|null} wall
 * @property {number|null} edgeIndex
 * @property {Point} p1
 * @property {Point} p2
 * @property {number} length
 */

/**
 * كل أضلاع غرفة كقطع مستقيمة موجّهة، **بنفس اتجاه قياس `position` للفتحات عليها بالضبط**
 * (من p1 لـp2، نفس اصطلاح openingMarkPoints للحالتين) — فالفترة المحلية يلي بترجع من
 * التقاطع بتنقارن مباشرة بمواضع الأبواب والنوافذ المخزّنة بلا أي تحويل إضافي.
 * @param {any} room
 * @returns {RoomEdge[]}
 */
export function roomEdges(room) {
  if (room.points && room.points.length >= 3) {
    return room.points.map((p1, i) => {
      const p2 = room.points[(i + 1) % room.points.length];
      return { room, wall: null, edgeIndex: i, p1, p2, length: Math.hypot(p2.x - p1.x, p2.y - p1.y) };
    });
  }
  const { gx, gy, gw, gh } = room;
  return [
    { room, wall: "top", edgeIndex: null, p1: { x: gx, y: gy }, p2: { x: gx + gw, y: gy }, length: gw },
    { room, wall: "bottom", edgeIndex: null, p1: { x: gx, y: gy + gh }, p2: { x: gx + gw, y: gy + gh }, length: gw },
    { room, wall: "left", edgeIndex: null, p1: { x: gx, y: gy }, p2: { x: gx, y: gy + gh }, length: gh },
    { room, wall: "right", edgeIndex: null, p1: { x: gx + gw, y: gy }, p2: { x: gx + gw, y: gy + gh }, length: gh },
  ];
}

/**
 * هل ضلعان هما نفس الجدار فعلياً؟ الشرط: طرفا B على بُعد عمودي مهمل عن **خط** A (استقامة
 * وتطابق بضربة وحدة)، وبينهم طول تراكب يستاهل. بترجع الفترة المحلية على كل ضلع بوحداته
 * الخاصة، ونقطتي الجزء المشترك بالعالم، و`flipped` = الضلعان بيمشوا بعكس بعض (الحالة
 * الطبيعية لغرفتين متجاورتين، لأن كل مضلع بيلف حوالين نفسه).
 * بتاخد **قطعة** موصوفة بطرفيها وطولها بس (مو ضلع غرفة كامل): هي هندسة صرفة ما بتحتاج
 * تعرف الغرفة ولا رقم الضلع، والتوصيف الضيق بيخلي اختبارها ممكن بقطع مباشرة.
 * @param {{ p1: Point, p2: Point, length: number }} ea
 * @param {{ p1: Point, p2: Point, length: number }} eb
 * @returns {{ a: {start: number, end: number}, b: {start: number, end: number}, p1: Point, p2: Point, length: number, flipped: boolean } | null}
 */
export function edgeOverlap(ea, eb) {
  const la = ea.length, lb = eb.length;
  if (!(la > EDGE_COLLINEAR_EPS) || !(lb > EDGE_COLLINEAR_EPS)) return null;
  const ux = (ea.p2.x - ea.p1.x) / la, uy = (ea.p2.y - ea.p1.y) / la;

  const perp = (p) => Math.abs((p.x - ea.p1.x) * uy - (p.y - ea.p1.y) * ux);
  if (perp(eb.p1) > EDGE_COLLINEAR_EPS || perp(eb.p2) > EDGE_COLLINEAR_EPS) return null;

  const proj = (p) => (p.x - ea.p1.x) * ux + (p.y - ea.p1.y) * uy;
  const tb1 = proj(eb.p1), tb2 = proj(eb.p2);
  const start = Math.max(0, Math.min(tb1, tb2));
  const end = Math.min(la, Math.max(tb1, tb2));
  if (end - start <= OVERLAP_EPS) return null;

  // نفس الجزء بمعامل B — لو B ماشي بعكس A، المعامل بينعكس
  const flipped = tb2 < tb1;
  const toB = (t) => (flipped ? tb1 - t : t - tb1);
  const clampB = (v) => Math.min(lb, Math.max(0, v));
  const b1 = toB(start), b2 = toB(end);

  return {
    a: { start, end },
    b: { start: clampB(Math.min(b1, b2)), end: clampB(Math.max(b1, b2)) },
    p1: { x: ea.p1.x + ux * start, y: ea.p1.y + uy * start },
    p2: { x: ea.p1.x + ux * end, y: ea.p1.y + uy * end },
    length: end - start,
    flipped,
  };
}

/**
 * @typedef {Object} PolySharedSide
 * @property {any} room
 * @property {"top"|"bottom"|"left"|"right"|null} wall
 * @property {number|null} edgeIndex
 * @property {number} start الفترة المحلية بوحدات هاد الضلع
 * @property {number} end
 * @property {number} edgeLength طول الضلع الكامل — لازم لتحويل مواضع الفتحات
 *
 * @typedef {Object} PolySharedBoundary
 * @property {PolySharedSide} a
 * @property {PolySharedSide} b
 * @property {Point} p1
 * @property {Point} p2
 * @property {number} length
 * @property {boolean} flipped
 */

/**
 * كل الحدود المشتركة يلي على الأقل وحدة من غرفتيها حرة الشكل.
 * @param {any[]} rooms
 * @returns {PolySharedBoundary[]}
 */
export function computePolygonSharedBoundaries(rooms) {
  const isPoly = (r) => !!(r.points && r.points.length >= 3);
  const out = [];
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i], af = a.floor ?? 0;
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j];
      if ((b.floor ?? 0) !== af) continue;
      if (!isPoly(a) && !isPoly(b)) continue; // مستطيل↔مستطيل: للمسار القديم حصرياً
      roomEdges(a).forEach((ea) => {
        roomEdges(b).forEach((eb) => {
          const ov = edgeOverlap(ea, eb);
          if (!ov) return;
          out.push({
            a: { room: a, wall: ea.wall, edgeIndex: ea.edgeIndex, start: ov.a.start, end: ov.a.end, edgeLength: ea.length },
            b: { room: b, wall: eb.wall, edgeIndex: eb.edgeIndex, start: ov.b.start, end: ov.b.end, edgeLength: eb.length },
            p1: ov.p1, p2: ov.p2, length: ov.length, flipped: ov.flipped,
          });
        });
      });
    }
  }
  return out;
}

/**
 * بتضيف فترات الحدود الحرة لنفس خريطة `sharedWallRanges` (بتعدّل الخريطة المعطاة وبترجعها)
 * — هيك منطق "ابنِ الجزء المتبقي بس" ومنع النوافذ على جدار مشترك بيشتغلوا للحالتين عبر
 * نفس المسار بالضبط، بلا فرع ثاني بكل مكان.
 * @param {Map<string, {start: number, end: number}[]>} map
 * @param {PolySharedBoundary[]} boundaries
 * @returns {Map<string, {start: number, end: number}[]>}
 */
export function addPolygonSharedRanges(map, boundaries) {
  const raw = new Map();
  boundaries.forEach((bnd) => {
    [bnd.a, bnd.b].forEach((side) => {
      const key = wallRangeKey(side.room.id, side.wall, side.edgeIndex);
      if (!raw.has(key)) raw.set(key, []);
      raw.get(key).push({ start: side.start, end: side.end });
    });
  });
  raw.forEach((ranges, key) => {
    map.set(key, mergeLocalRanges([...(map.get(key) || []), ...ranges]));
  });
  return map;
}

export function dedupeDoorShapes(shapes) {
  const out = [];
  shapes.forEach((s) => {
    if (!out.some((o) => Math.abs(o.start - s.start) < 0.05)) out.push(s);
  });
  return out;
}

// يحوّل صف فتحة مخزّن بقاعدة البيانات (wall/kind/position) لشكل buildWall الداخلي
/**
 * @param {import("./types").Opening} o
 * @param {number} wallLength
 * @param {number} wallHeight
 * @returns {{ start: number, width: number, sill: number, openH: number, isDoor: boolean }}
 */
export function openingRowToShape(o, wallLength, wallHeight) {
  const isDoor = o.kind === "door";
  const width = resolveOpeningWidth(o);
  const sill = isDoor ? 0 : WIN_SILL;
  const openH = isDoor ? DOOR_H : clamp(1.3, 0.3, wallHeight - WIN_SILL - 0.25);
  const start = clamp(Number(o.position) - width / 2, 0, Math.max(0, wallLength - width));
  return { start, width, sill, openH, isDoor };
}

// بيستخدم فتحات الغرفة المخزّنة لهاد الجدار إذا وجدت، وإلا بيرجع للحساب التلقائي
// (يغطي الغرف يلي انرسمت قبل إضافة جدول openings)
function resolveWallOpenings(roomOpenings, wall, wallLength, wallHeight, isDoorWallFallback) {
  // الاحتياطي التلقائي بس لغرفة ما إلها بيانات فتحات محفوظة إطلاقاً (غرف قديمة من قبل جدول
  // openings) — لو الغرفة إلها بيانات (حتى لو صفر فتحة على هاد الجدار تحديداً، مثلاً بعد ما
  // المستخدم حذف آخر فتحة فيه)، ما لازم نرجع نولّد فتحة تلقائية بديلة
  if (roomOpenings == null) return computeWallOpenings(wallLength, wallHeight, isDoorWallFallback);
  return roomOpenings.filter((o) => o.wall === wall).map((o) => openingRowToShape(o, wallLength, wallHeight));
}

// بيبني جدار واحد كقطع (أعمدة + عتبات فوق/تحت الفتحات) حوالين فتحات الأبواب/النوافذ،
// بدل جدار صلب واحد — نفس فكرة فجوة الباب الأصلية بس معمّمة لأكثر من فتحة
function buildWall(group, animState, textureCache, wallColorHex, wallMaterial, opts) {
  const { axis, u0, fixed, wallLength, wallHeight, openings, floorBaseY = 0 } = opts;
  const worldPos = (u) => (axis === "x" ? { x: u0 + u, z: fixed } : { x: fixed, z: u0 + u });

  const sorted = openings.slice().sort((a, b) => a.start - b.start);

  let cursor = 0;
  const pillars = [];
  sorted.forEach((o) => {
    if (o.start > cursor + 0.02) pillars.push({ start: cursor, end: o.start });
    cursor = Math.max(cursor, o.start + o.width);
  });
  if (cursor < wallLength - 0.02) pillars.push({ start: cursor, end: wallLength });

  pillars.forEach((p) => {
    const segLen = p.end - p.start;
    if (segLen <= 0.02) return;
    const midU = (p.start + p.end) / 2;
    const pos = worldPos(midU);
    const w = axis === "x" ? segLen : WALL_T;
    const d = axis === "x" ? WALL_T : segLen;
    const mat = texturedMaterial(textureCache, wallColorHex, "wall", segLen, wallHeight, 0.85, wallMaterial);
    addGrowBox(group, animState, w, wallHeight, d, pos.x, floorBaseY, pos.z, mat, WALL_DELAY);
  });

  sorted.forEach((o) => {
    const midU = o.start + o.width / 2;
    const pos = worldPos(midU);
    const w = axis === "x" ? o.width : WALL_T;
    const d = axis === "x" ? WALL_T : o.width;

    if (o.sill > 0.02) {
      const sillMat = texturedMaterial(textureCache, wallColorHex, "wall", o.width, o.sill, 0.85, wallMaterial);
      addGrowBox(group, animState, w, o.sill, d, pos.x, floorBaseY, pos.z, sillMat, WALL_DELAY);
    }
    const headerBottom = o.sill + o.openH;
    const headerH = wallHeight - headerBottom;
    if (headerH > 0.02) {
      const headerMat = texturedMaterial(textureCache, wallColorHex, "wall", o.width, headerH, 0.85, wallMaterial);
      addGrowBox(group, animState, w, headerH, d, pos.x, floorBaseY + headerBottom, pos.z, headerMat, WALL_DELAY);
    }

    if (o.isDoor) {
      const doorMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.7 });
      const dw = axis === "x" ? o.width - 0.06 : 0.05;
      const dd = axis === "x" ? 0.05 : o.width - 0.06;
      addGrowBox(group, animState, dw, o.openH, dd, pos.x, floorBaseY, pos.z, doorMat, FIXTURE_DELAY);
    } else {
      const glassMat = new THREE.MeshStandardMaterial({
        color: 0x9fd8e8, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.1, side: THREE.DoubleSide,
      });
      const gw = axis === "x" ? o.width - 0.05 : 0.03;
      const gd = axis === "x" ? 0.03 : o.width - 0.05;
      const mesh = addGrowBox(group, animState, gw, o.openH - 0.05, gd, pos.x, floorBaseY + o.sill, pos.z, glassMat, FIXTURE_DELAY);
      mesh.castShadow = false;
    }
  });
}

// بلاطة سقف/أرضية بين الطوابق لكل غرفة — لازمة بس لو في طابق فوقها فعلاً بالمشروع (تسدّ
// الفجوة البصرية مع أرضية الطابق يلي فوق)، فبتُبنى دايماً بهاي الحالة بغض النظر عن has_roof.
// أما الغرفة بأعلى طابق موجود بالمشروع (ما في طابق فوقها إطلاقاً) فبلاطتها تتبع has_roof
// بالكامل: بلا سطح = مكشوفة فعلاً بلا أي بلاطة (سماء مفتوحة)، مو بس بلا حافة/parapet
function buildRoomRoof(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, wallMaterial, cx, cz, withParapet, needsSlabForFloorAbove, center, stairHoles = []) {
  if (!withParapet && !needsSlabForFloorAbove) return;

  // سقف جملوني/hip بس للحالة "الحقيقية": الغرفة بأعلى طابق (ما في طابق فوقها يحتاج بلاطة أرضية)
  // وطالبة سطح فعلاً. لو في طابق فوق، لازم بلاطة مسطحة دايماً (وظيفتها أرضية الطابق الأعلى،
  // مو قرار تصميم) بغض النظر عن roof_type — نفس القيد المطبّق على الغرف الحرة (points) أصلاً
  if (withParapet && !needsSlabForFloorAbove && !room.points) {
    if (room.roof_type === "gable") {
      buildGableRoof(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, wallMaterial, cx, cz);
      return;
    }
    if (room.roof_type === "hip") {
      buildHipRoof(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, cx, cz);
      return;
    }
  }

  const roofColor = new THREE.Color(wallColorHex).multiplyScalar(0.72);
  const roofHex = `#${roofColor.getHexString()}`;

  const slabW = room.gw + ROOF_OVERHANG * 2;
  const slabD = room.gh + ROOF_OVERHANG * 2;
  const slabMat = texturedMaterial(textureCache, roofHex, "roof", slabW, slabD, 0.95);
  if (stairHoles.length > 0) {
    // A stair below rises into this slab — cut a matching stairwell
    // opening instead of the ordinary solid box, same shape-with-holes
    // mechanism buildPolygonRoomShell already uses for free-form rooms.
    const outer = [
      { x: room.gx - ROOF_OVERHANG, y: room.gy - ROOF_OVERHANG },
      { x: room.gx + room.gw + ROOF_OVERHANG, y: room.gy - ROOF_OVERHANG },
      { x: room.gx + room.gw + ROOF_OVERHANG, y: room.gy + room.gh + ROOF_OVERHANG },
      { x: room.gx - ROOF_OVERHANG, y: room.gy + room.gh + ROOF_OVERHANG },
    ];
    const slabGeo = buildFlatSlabGeometry(outer, ROOF_T, center, stairHoles);
    addGrowSlab(group, animState, slabGeo, slabMat, floorBaseY + wallHeight, ROOF_T, ROOF_DELAY);
  } else {
    addGrowBox(group, animState, slabW, ROOF_T, slabD, cx, floorBaseY + wallHeight, cz, slabMat, ROOF_DELAY);
  }

  if (!withParapet) return;

  const pw = room.gw + WALL_T, pd = room.gh + WALL_T;
  const parapetBottom = floorBaseY + wallHeight + ROOF_T;
  const x0 = cx - room.gw / 2, x1 = cx + room.gw / 2;
  const z0 = cz - room.gh / 2, z1 = cz + room.gh / 2;

  const nsMat = texturedMaterial(textureCache, roofHex, "roof", pw, PARAPET_H, 0.95);
  const ewMat = texturedMaterial(textureCache, roofHex, "roof", pd, PARAPET_H, 0.95);

  addGrowBox(group, animState, pw, PARAPET_H, WALL_T, cx, parapetBottom, z0, nsMat, ROOF_DELAY);
  addGrowBox(group, animState, pw, PARAPET_H, WALL_T, cx, parapetBottom, z1, nsMat, ROOF_DELAY);
  addGrowBox(group, animState, WALL_T, PARAPET_H, pd, x0, parapetBottom, cz, ewMat, ROOF_DELAY);
  addGrowBox(group, animState, WALL_T, PARAPET_H, pd, x1, parapetBottom, cz, ewMat, ROOF_DELAY);
}

// سقف جملوني (gable): حافة (ridge) بمحاذاة البعد الأطول للغرفة، وميل متماثل بزاوية ROOF_PITCH
// عبر البعد الأقصر. صفحتان مائلتان (صندوق نحيف داخل Group مدوّر حوالين خط الحافة لكل جانب —
// نفس أسلوب buildAngledWallSegment بمجموعة مُدوَّرة + addGrowBox بإحداثيات محلية)، وجدار
// مثلثي على كل طرف من طرفي الحافة بلون الجدران (تقريب بصناديق أفقية متدرجة العرض، نفس أسلوب
// درجات السلم بالضبط — بلا حاجة لهندسة Shape/Extrude أو دوران إضافي حول محور تاني).
// بروز السقف (ROOF_OVERHANG) بيغطي الفرق البسيط بين ارتفاع الحافة الفعلي عند حافة الجدار
// وقمة المثلث (نفس القيمة ridgeHeight تُستخدم للاثنين — تبسيط متعمّد، الفرق < 15 سم عملياً)
function buildGableRoof(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, wallMaterial, cx, cz) {
  const ridgeAlongX = room.gw >= room.gh;
  const span = (ridgeAlongX ? room.gh : room.gw) + ROOF_OVERHANG * 2;
  const ridgeLen = (ridgeAlongX ? room.gw : room.gh) + ROOF_OVERHANG * 2;
  const halfSpan = span / 2;
  const ridgeHeight = halfSpan * Math.tan(ROOF_PITCH);
  const slopeLen = halfSpan / Math.cos(ROOF_PITCH);
  const baseY = floorBaseY + wallHeight;

  const roofColor = new THREE.Color(wallColorHex).multiplyScalar(0.72);
  const roofHex = `#${roofColor.getHexString()}`;
  const slopeMat = texturedMaterial(textureCache, roofHex, "roof", slopeLen, ridgeLen, 0.95);

  [-1, 1].forEach((side) => {
    const slopeGroup = new THREE.Group();
    slopeGroup.position.set(cx, baseY + ridgeHeight, cz);
    if (ridgeAlongX) slopeGroup.rotation.x = side * ROOF_PITCH;
    else slopeGroup.rotation.z = -side * ROOF_PITCH;
    group.add(slopeGroup);
    const w = ridgeAlongX ? ridgeLen : slopeLen;
    const d = ridgeAlongX ? slopeLen : ridgeLen;
    const xOff = ridgeAlongX ? 0 : (side * slopeLen) / 2;
    const zOff = ridgeAlongX ? (side * slopeLen) / 2 : 0;
    addGrowBox(slopeGroup, animState, w, ROOF_T, d, xOff, 0, zOff, slopeMat, ROOF_DELAY);
  });

  const wallSpan = ridgeAlongX ? room.gh : room.gw; // عرض الجدار المثلثي الفعلي عند القاعدة (بلا بروز)
  const wallHalfRidgeLen = (ridgeAlongX ? room.gw : room.gh) / 2; // بعد طرف الجدار الحقيقي عن المركز (بلا بروز)
  const GABLE_STEPS = 10;
  const gableMat = texturedMaterial(textureCache, wallColorHex, "wall", wallSpan, ridgeHeight, 0.85, wallMaterial);
  [-1, 1].forEach((endSide) => {
    const x = ridgeAlongX ? cx + endSide * wallHalfRidgeLen : cx;
    const z = ridgeAlongX ? cz : cz + endSide * wallHalfRidgeLen;
    for (let i = 0; i < GABLE_STEPS; i++) {
      const t0 = i / GABLE_STEPS, t1 = (i + 1) / GABLE_STEPS;
      const stepH = ridgeHeight / GABLE_STEPS;
      const yMid = ridgeHeight * (t0 + t1) / 2;
      const widthAtMid = wallSpan * (1 - (t0 + t1) / 2); // بيضيق تدريجياً كل ما اقتربنا من القمة (تقريب مثلث)
      const w = ridgeAlongX ? WALL_T : widthAtMid;
      const d = ridgeAlongX ? widthAtMid : WALL_T;
      addGrowBox(group, animState, w, stepH, d, x, baseY + yMid - stepH / 2, z, gableMat, ROOF_DELAY);
    }
  });
}

// هندسة سطح "أربعة ميول" (hip) — 4 أوجه مستوية حقيقية (بلا تقريب صناديق): وجهان شبه منحرف
// (الضلعان الطويلان، من حافة الجدار الطويلة لطرفي الحافة/ridge) ووجهان مثلث (الضلعان
// القصيران، من حافة الجدار القصيرة لطرف الحافة الأقرب). كل الأوجه بميل ROOF_PITCH نفسه —
// هندسة "hip roof" المعيارية: طول الحافة = البعد الطويل - البعد القصير (تلقائياً بيصير صفر
// لغرفة مربعة = سطح هرمي بأربعة أوجه مثلثة بس، حالة خاصة بلا كود إضافي). المحور الطويل دايماً
// x هون (استدعاء buildHipRoof بيدوّر الهندسة كاملة 90° لو الحافة على محور z — دوران كامل
// بمضاعف 90° عبر geometry.rotateY، مو زاوية جزئية، فبلا أي خطر تقريب/إشارة خاطئة).
// الرؤوس مبنية بإحداثيات cx/cz المطلقة مباشرة (بعكس buildFlatSlabGeometry يلي بيرجع للمركز
// بعدين addGrowSlab بيحطها بموضع 0,0 — هون أسهل نبني الإحداثيات المطلقة مباشرة بما إنه
// مستطيل بسيط بلا حاجة لـ THREE.Shape)، ومزاحة عمودياً بمقدار ridgeHeight/2 (نفس مبدأ
// buildFlatSlabGeometry: نمركز الهندسة حوالين الصفر المحلي عشان تتوافق مع animState.meshes)
function buildHipRoofGeometry(cx, cz, hw, hd, ridgeHeight) {
  const yShift = ridgeHeight / 2;
  const A = [cx - hw, -yShift, cz - hd];
  const B = [cx + hw, -yShift, cz - hd];
  const C = [cx + hw, -yShift, cz + hd];
  const D = [cx - hw, -yShift, cz + hd];
  const R1 = [cx - (hw - hd), ridgeHeight - yShift, cz];
  const R2 = [cx + (hw - hd), ridgeHeight - yShift, cz];

  const tris = [
    D, C, R2, D, R2, R1, // وجه شبه منحرف أمامي (z = cz+hd)
    B, A, R1, B, R1, R2, // وجه شبه منحرف خلفي (z = cz-hd)
    A, D, R1,            // وجه مثلث جانب سالب-x
    C, B, R2,            // وجه مثلث جانب موجب-x
  ];

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tris.flat()), 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildHipRoof(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, cx, cz) {
  const ridgeAlongX = room.gw >= room.gh;
  const span = (ridgeAlongX ? room.gh : room.gw) + ROOF_OVERHANG * 2; // القصير
  const ridgeFull = (ridgeAlongX ? room.gw : room.gh) + ROOF_OVERHANG * 2; // الطويل
  const halfSpan = span / 2;
  const halfRidgeFull = ridgeFull / 2;
  const ridgeHeight = halfSpan * Math.tan(ROOF_PITCH);

  const geometry = ridgeAlongX
    ? buildHipRoofGeometry(cx, cz, halfRidgeFull, halfSpan, ridgeHeight)
    : buildHipRoofGeometry(0, 0, halfRidgeFull, halfSpan, ridgeHeight);
  if (!ridgeAlongX) {
    geometry.rotateY(Math.PI / 2); // يبدّل المحور الطويل من x لـ z بدوران كامل 90° (بلا cx/cz بعد — نضيفهم بترجمة مباشرة تحت)
    geometry.translate(cx, 0, cz);
  }

  const roofColor = new THREE.Color(wallColorHex).multiplyScalar(0.72);
  const roofHex = `#${roofColor.getHexString()}`;
  const roofMat = texturedMaterial(textureCache, roofHex, "roof", ridgeFull, span, 0.95);
  roofMat.side = THREE.DoubleSide;

  addGrowSlab(group, animState, geometry, roofMat, floorBaseY + wallHeight, ridgeHeight, ROOF_DELAY);
}

// دوران محلي بمضاعفات 90° بالضبط (بلا أي دوال مثلثية) — يدوّر نقطة حوالين مركز القطعة
function rotateLocal(x, z, rotation) {
  switch (rotation) {
    case 90: return { x: -z, z: x };
    case 180: return { x: -x, z: -z };
    case 270: return { x: z, z: -x };
    default: return { x, z };
  }
}

// بيبني صندوق واحد من تركيبة قطعة أثاث — يدوّر مركز الصندوق المحلي (cx,cz) حوالين مركز
// القطعة، وبيبدّل عرض/عمق الصندوق (w/d) لو الدوران 90 أو 270 (تدوير صندوق محاذي للمحاور
// بزاوية قائمة بينتج صندوق محاذي جديد بأبعاد مبدّلة، بلا أي تقريب أو حاجة لمثلثات)
function addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec) {
  const rotation = item.rotation || 0;
  const { x: lx, z: lz } = rotateLocal(spec.cx, spec.cz, rotation);
  const swapped = rotation === 90 || rotation === 270;
  const w = swapped ? spec.d : spec.w;
  const d = swapped ? spec.w : spec.d;
  const mat = texturedMaterial(textureCache, spec.color, "wall", w, spec.h, 0.75);
  addGrowBox(group, animState, w, spec.h, d, worldX + lx, floorBaseY + spec.bottomY, worldZ + lz, mat, FURNITURE_DELAY);
}

function buildBed(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.6, d: 2.0, h: 0.35, bottomY: 0, color: "#8B5A2B" });
  box({ cx: 0, cz: 0, w: 1.5, d: 1.9, h: 0.18, bottomY: 0.35, color: "#EDE7DC" });
  box({ cx: 0, cz: -0.96, w: 1.6, d: 0.08, h: 0.55, bottomY: 0.35, color: "#8B5A2B" });
}

function buildSofa(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.8, d: 0.85, h: 0.4, bottomY: 0, color: "#3B4454" });
  box({ cx: 0, cz: -0.35, w: 1.8, d: 0.15, h: 0.35, bottomY: 0.4, color: "#3B4454" });
  box({ cx: -0.825, cz: 0, w: 0.15, d: 0.85, h: 0.55, bottomY: 0, color: "#2C3444" });
  box({ cx: 0.825, cz: 0, w: 0.15, d: 0.85, h: 0.55, bottomY: 0, color: "#2C3444" });
}

function buildTable(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.4, d: 0.8, h: 0.05, bottomY: 0.7, color: "#6B4A32" });
  const legOffsets = [[-0.65, -0.35], [0.65, -0.35], [-0.65, 0.35], [0.65, 0.35]];
  legOffsets.forEach(([cx, cz]) => box({ cx, cz, w: 0.06, d: 0.06, h: 0.7, bottomY: 0, color: "#3A2A1E" }));
}

function buildWardrobe(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.2, d: 0.6, h: 1.85, bottomY: 0, color: "#C9A876" });
  box({ cx: 0, cz: 0, w: 1.2, d: 0.6, h: 0.05, bottomY: 1.85, color: "#A9895C" });
}

function buildSink(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.9, d: 0.55, h: 0.82, bottomY: 0, color: "#E8ECF0" });
  box({ cx: 0, cz: -0.05, w: 0.55, d: 0.35, h: 0.08, bottomY: 0.75, color: "#B9C2CC" });
  box({ cx: 0, cz: -0.25, w: 0.9, d: 0.05, h: 0.35, bottomY: 0.82, color: "#E8ECF0" });
}

function buildNightstand(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.45, d: 0.4, h: 0.48, bottomY: 0, color: "#C9A876" });
  box({ cx: 0, cz: 0, w: 0.45, d: 0.4, h: 0.02, bottomY: 0.48, color: "#A9895C" });
}

function buildArmchair(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.75, d: 0.75, h: 0.4, bottomY: 0, color: "#3B4454" });
  box({ cx: 0, cz: -0.3, w: 0.75, d: 0.15, h: 0.35, bottomY: 0.4, color: "#3B4454" });
  box({ cx: -0.3, cz: 0, w: 0.15, d: 0.75, h: 0.5, bottomY: 0, color: "#2C3444" });
  box({ cx: 0.3, cz: 0, w: 0.15, d: 0.75, h: 0.5, bottomY: 0, color: "#2C3444" });
}

function buildTvUnit(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.4, d: 0.4, h: 0.45, bottomY: 0, color: "#3B4454" });
  box({ cx: 0, cz: -0.15, w: 1.1, d: 0.05, h: 0.65, bottomY: 0.45, color: "#1A1A1D" });
}

function buildDiningTable(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.6, d: 0.9, h: 0.05, bottomY: 0.72, color: "#5A3D28" });
  const legOffsets = [[-0.72, -0.4], [0.72, -0.4], [-0.72, 0.4], [0.72, 0.4]];
  legOffsets.forEach(([cx, cz]) => box({ cx, cz, w: 0.07, d: 0.07, h: 0.72, bottomY: 0, color: "#3A2A1E" }));
}

function buildChair(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.42, d: 0.42, h: 0.05, bottomY: 0.45, color: "#4A4A52" });
  box({ cx: 0, cz: -0.185, w: 0.42, d: 0.05, h: 0.4, bottomY: 0.45, color: "#4A4A52" });
  const legOffsets = [[-0.17, -0.17], [0.17, -0.17], [-0.17, 0.17], [0.17, 0.17]];
  legOffsets.forEach(([cx, cz]) => box({ cx, cz, w: 0.04, d: 0.04, h: 0.45, bottomY: 0, color: "#2C3444" }));
}

function buildToilet(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0.08, w: 0.4, d: 0.5, h: 0.4, bottomY: 0, color: "#F2F2F4" });
  box({ cx: 0, cz: -0.28, w: 0.38, d: 0.15, h: 0.35, bottomY: 0.4, color: "#F2F2F4" });
}

function buildBathtub(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.7, d: 0.75, h: 0.55, bottomY: 0, color: "#F2F2F4" });
  box({ cx: 0, cz: 0, w: 1.5, d: 0.55, h: 0.4, bottomY: 0.12, color: "#DCE3E8" });
}

function buildShower(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.9, d: 0.9, h: 0.05, bottomY: 0, color: "#DCE3E8" });
  box({ cx: -0.44, cz: 0, w: 0.03, d: 0.9, h: 1.9, bottomY: 0.05, color: "#9FD8E8" });
  box({ cx: 0, cz: -0.44, w: 0.9, d: 0.03, h: 1.9, bottomY: 0.05, color: "#9FD8E8" });
}

function buildKitchenCounter(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 2.0, d: 0.6, h: 0.85, bottomY: 0, color: "#DCDCE1" });
  box({ cx: 0, cz: 0, w: 2.0, d: 0.62, h: 0.04, bottomY: 0.85, color: "#1A1A1D" });
}

function buildStove(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.6, d: 0.6, h: 0.85, bottomY: 0, color: "#DCDCE1" });
  box({ cx: 0, cz: 0, w: 0.55, d: 0.55, h: 0.03, bottomY: 0.85, color: "#1A1A1D" });
}

function buildFridge(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.7, d: 0.7, h: 1.8, bottomY: 0, color: "#E8ECF0" });
  box({ cx: 0.3, cz: -0.36, w: 0.03, d: 0.1, h: 0.4, bottomY: 0.9, color: "#8E8E96" });
}

function buildDesk(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 1.2, d: 0.6, h: 0.04, bottomY: 0.72, color: "#6B4A32" });
  box({ cx: 0.4, cz: 0, w: 0.35, d: 0.55, h: 0.72, bottomY: 0, color: "#4A4A52" });
  const legOffsets = [[-0.55, -0.25], [-0.55, 0.25]];
  legOffsets.forEach(([cx, cz]) => box({ cx, cz, w: 0.05, d: 0.05, h: 0.72, bottomY: 0, color: "#3A2A1E" }));
}

function buildBookshelf(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  const box = (spec) => addFurnitureBox(group, animState, textureCache, item, worldX, worldZ, floorBaseY, spec);
  box({ cx: 0, cz: 0, w: 0.9, d: 0.3, h: 1.8, bottomY: 0, color: "#8B5A2B" });
  [0.5, 1.0, 1.5].forEach((y) => box({ cx: 0, cz: 0, w: 0.85, d: 0.28, h: 0.03, bottomY: y, color: "#6B4A32" }));
}

// بتوزّع كل قطعة أثاث على دالة البناء المناسبة — كل الصناديق تنضاف كأطفال مباشرين لـ group
// (بلا Three.Group وسيطة)، فحلقة التنظيف بأول rebuildGroup بتتخلص منها عادي بلا أي تسريب
/**
 * @param {THREE.Group} group
 * @param {any} animState
 * @param {Map<string, THREE.Texture>} textureCache
 * @param {import("./types").FurnitureItem} item
 * @param {number} worldX
 * @param {number} worldZ
 * @param {number} floorBaseY
 */
export function buildFurnitureItem(group, animState, textureCache, item, worldX, worldZ, floorBaseY) {
  switch (item.kind) {
    case "bed": return buildBed(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "sofa": return buildSofa(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "table": return buildTable(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "wardrobe": return buildWardrobe(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "sink": return buildSink(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "nightstand": return buildNightstand(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "armchair": return buildArmchair(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "tv_unit": return buildTvUnit(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "dining_table": return buildDiningTable(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "chair": return buildChair(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "toilet": return buildToilet(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "bathtub": return buildBathtub(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "shower": return buildShower(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "kitchen_counter": return buildKitchenCounter(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "stove": return buildStove(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "fridge": return buildFridge(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "desk": return buildDesk(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    case "bookshelf": return buildBookshelf(group, animState, textureCache, item, worldX, worldZ, floorBaseY);
    default: return;
  }
}

// IRC R311.7.1 sets 0.914 m (36 in) as the minimum clear width for a US
// dwelling's egress stair; DIN 18065 (the German/widely-referenced
// European stair standard) sets 0.80 m for a private/secondary stair
// (1.00 m for a shared/main stair in a multi-unit building, which this
// tool doesn't distinguish, so the more permissive private-stair figure
// is used). Dubai Building Code 2021 (DBC), Part K (Villas), clause
// K.5.5.2.2 sets 1.00 m (1000 mm) as the minimum clear stairway width in
// a villa — verified against the code's own text (DBC 2021 Part K, p.
// K40) via a code-compliance report that reproduces that page, not just
// a secondary paraphrase. STAIR_WIDTH is the default a new stair is
// drawn with (a comfortable residential width above any of the three
// minimums); the applicable minimum is overridable per stair (see
// stairFootprint's width param / the Toolbar's Width field) down to
// whichever standard the project uses.
export const STAIR_WIDTH = 1.0;
export const STAIR_MIN_WIDTH_IRC = 0.914;
export const STAIR_MIN_WIDTH_EU = 0.80;
export const STAIR_MIN_WIDTH_UAE = 1.00;
export function stairMinWidth(standard) {
  if (standard === 'eu') return STAIR_MIN_WIDTH_EU;
  if (standard === 'uae') return STAIR_MIN_WIDTH_UAE;
  return STAIR_MIN_WIDTH_IRC;
}
export function stairMinWidthCodeRef(standard) {
  if (standard === 'eu') return 'DIN 18065';
  if (standard === 'uae') return 'DBC K.5.5.2.2';
  return 'IRC R311.7.1';
}
// Maximum riser height — IRC R311.7.5.1 sets 7-3/4 in (0.1968 m), a
// precise, widely-cited figure. DIN 18065 (the same EU reference used
// for stair width above) commonly cites ~190 mm as the practical
// maximum for a comfortable private stair, but — same situation as
// roomTypes.js's EU/UAE room minimums — there's no single verified
// pan-European or DBC-specific maximum riser clause to cite as
// precisely as IRC's, so both use that same representative 190 mm
// figure, honestly labeled as practice rather than an invented clause.
export const STAIR_MAX_RISER_IRC = 0.1968;
export const STAIR_MAX_RISER_PRACTICE = 0.19;
export function stairMaxRiser(standard) {
  return standard === 'irc' || !standard ? STAIR_MAX_RISER_IRC : STAIR_MAX_RISER_PRACTICE;
}
export function stairMaxRiserCodeRef(standard) {
  if (standard === 'eu') return 'EU practice (DIN 18065, ~190mm typical — varies by country)';
  if (standard === 'uae') return 'UAE practice (DBC Part B maximum riser not verified)';
  return 'IRC R311.7.5.1';
}
const STAIR_STEP_DEPTH = 0.28;
const STAIR_RISER_TARGET = 0.18;
const STAIRS_DELAY = 0.85;

// بعد مساحة السلم (w=العرض الثابت، d=طول المسار الكلي، numSteps=عدد الدرجات) قبل أي دوران —
// محسوب من ارتفاع الطابق الفعلي (floorToFloorHeight) عشان السلم يوصل بالضبط لسطح الطابق
// التالي مهما كان ارتفاعه. مصدر وحيد يشترك فيه البناء ثلاثي الأبعاد وتفاعل المخطط 2D
/**
 * @param {number} floorToFloorHeight
 * @param {number} [width]
 * @returns {{ w: number, d: number, numSteps: number }}
 */
export function stairFootprint(floorToFloorHeight, width = STAIR_WIDTH) {
  const numSteps = Math.max(4, Math.round(floorToFloorHeight / STAIR_RISER_TARGET));
  return { w: width, d: numSteps * STAIR_STEP_DEPTH, numSteps };
}

// Absolute-plan-coordinate rectangle a stair's footprint occupies,
// matching buildStaircase's exact step placement convention (steps run
// from -totalRun/2 to +totalRun/2 along the stair's own forward axis,
// centered at (stair.x, stair.y), width/run swapped at 90°/270° the same
// way furniture rotation swaps w/d) — the single source of truth used
// both to render the stair and to cut the matching stairwell opening in
// the floor slab directly above it (see roomStairHoles below).
export function stairFootprintRect(stair, floorToFloorHeight) {
  const width = stair.width ?? STAIR_WIDTH;
  const { d: totalRun } = stairFootprint(floorToFloorHeight, width);
  const swapped = (stair.rotation || 0) === 90 || (stair.rotation || 0) === 270;
  const halfW = (swapped ? totalRun : width) / 2;
  const halfD = (swapped ? width : totalRun) / 2;
  return [
    { x: stair.x - halfW, y: stair.y - halfD },
    { x: stair.x + halfW, y: stair.y - halfD },
    { x: stair.x + halfW, y: stair.y + halfD },
    { x: stair.x - halfW, y: stair.y + halfD },
  ];
}

// Every stairwell opening a room's own floor-above slab needs — one
// hole per stair that both (a) rises FROM this room's floor (so it
// punches UP into the slab sitting on top of this room) and (b) has its
// footprint center inside this room's bounds. A simple containment
// check, not a full polygon intersection: correct for the ordinary case
// of a stair drawn fully inside the room it rises through, and no other
// geometry in this tool validates a stair straddling a room boundary
// either. Without this, the slab above was rendered as a solid box
// right through the stair — visually wrong and, since a real stairwell
// needs headroom along its whole run, structurally wrong too.
export function roomStairHoles(room, stairs, floorBaseYMap) {
  const floorNum = room.floor ?? 0;
  const x0 = room.gx, x1 = room.gx + room.gw, y0 = room.gy, y1 = room.gy + room.gh;
  const floorToFloorHeight = floorBaseYMap.get(floorNum + 1) - floorBaseYMap.get(floorNum);
  if (!(floorToFloorHeight > 0)) return [];
  return (stairs || [])
    .filter((s) => (s.floor ?? 0) === floorNum && s.x > x0 && s.x < x1 && s.y > y0 && s.y < y1)
    .map((s) => stairFootprintRect(s, floorToFloorHeight));
}

// سلم صلب كلاسيكي: كل درجة صندوق قاعدته دايماً عند مستوى أرضية الطابق السفلي وارتفاعه يزيد
// تدريجياً — آخر درجة توصل بالضبط لـ floorBaseY + floorToFloorHeight (سطح الطابق التالي).
// نفس آلية دوران الأثاث بالضبط (rotateLocal + تبديل w/d عند 90/270)، بلا Three.Group وسيطة
/**
 * @param {THREE.Group} group
 * @param {any} animState
 * @param {Map<string, THREE.Texture>} textureCache
 * @param {Stair} stair
 * @param {number} floorToFloorHeight
 * @param {number} worldX
 * @param {number} worldZ
 * @param {number} floorBaseY
 * @param {string} wallColorHex - قيمة لون CSS (متوافقة مباشرة مع THREE.Color)، مو رقم hex فعلي
 */
export function buildStaircase(group, animState, textureCache, stair, floorToFloorHeight, worldX, worldZ, floorBaseY, wallColorHex) {
  const width = stair.width ?? STAIR_WIDTH;
  const { d: totalRun, numSteps } = stairFootprint(floorToFloorHeight, width);
  const riserHeight = floorToFloorHeight / numSteps;
  const rotation = stair.rotation || 0;
  const stepColor = new THREE.Color(wallColorHex).multiplyScalar(0.85);
  const stepHex = `#${stepColor.getHexString()}`;
  const swapped = rotation === 90 || rotation === 270;

  for (let i = 0; i < numSteps; i++) {
    const cz = -totalRun / 2 + (i + 0.5) * STAIR_STEP_DEPTH;
    const h = (i + 1) * riserHeight;
    const { x: lx, z: lz } = rotateLocal(0, cz, rotation);
    const w = swapped ? STAIR_STEP_DEPTH : width;
    const d = swapped ? width : STAIR_STEP_DEPTH;
    const mat = texturedMaterial(textureCache, stepHex, "wall", w, h, 0.8);
    addGrowBox(group, animState, w, h, d, worldX + lx, floorBaseY, worldZ + lz, mat, STAIRS_DELAY);
  }
}

// جدار واحد بزاوية حرة (مو بالضرورة محاذي للمحاور) بين نقطتين مطلقتين (بالمتر) — أول
// استخدام لزوايا حرة (atan2) بكل الملف؛ الدوران الوحيد الموجود قبلها مضاعفات 90° بس
// (الأثاث/السلالم). يُبنى داخل Three.Group بموضع منتصف الضلع ودوران مساوٍ لزاوية الضلع،
// فالمحور المحلي Z يصير دايماً "طول الضلع" (من p1 لـ p2) والمحور X سماكة الجدار — نفس
// فكرة WALL_T بالجدران العادية بلا حاجة لأي حساب زوايا إضافي بعد هيك.
// openings (اختياري): نفس شكل مخرجات openingRowToShape ({start,width,sill,openH,isDoor})
// بس start مقاسة من p1 — نفس منطق buildWall (أعمدة + عتبات فوق/تحت الفتحة) بس بالإطار
// المحلي للجدار المايل بدل axis="x"/"z" العالمي؛ بلا فتحات = صندوق واحد صلب زي قبل
function buildAngledWallSegment(group, animState, textureCache, wallColorHex, wallMaterial, p1, p2, wallHeight, floorBaseY, center, openings = []) {
  const dx = p2.x - p1.x, dz = p2.y - p1.y;
  const length = Math.hypot(dx, dz);
  if (length < 0.02) return;
  const angle = Math.atan2(dx, dz);
  const midX = (p1.x + p2.x) / 2 - center.x;
  const midZ = (p1.y + p2.y) / 2 - center.z;

  const wallGroup = new THREE.Group();
  wallGroup.position.set(midX, floorBaseY, midZ);
  wallGroup.rotation.y = angle;
  group.add(wallGroup);

  const sorted = openings.slice().sort((a, b) => a.start - b.start);
  const localZ = (u) => u - length / 2; // u = بعد من p1 (0..length) → إحداثي محلي ممركز حوالين منتصف الضلع

  let cursor = 0;
  const pillars = [];
  sorted.forEach((o) => {
    if (o.start > cursor + 0.02) pillars.push({ start: cursor, end: o.start });
    cursor = Math.max(cursor, o.start + o.width);
  });
  if (cursor < length - 0.02) pillars.push({ start: cursor, end: length });

  pillars.forEach((p) => {
    const segLen = p.end - p.start;
    if (segLen <= 0.02) return;
    const mat = texturedMaterial(textureCache, wallColorHex, "wall", segLen, wallHeight, 0.85, wallMaterial);
    addGrowBox(wallGroup, animState, WALL_T, wallHeight, segLen, 0, 0, localZ((p.start + p.end) / 2), mat, WALL_DELAY);
  });

  sorted.forEach((o) => {
    const z = localZ(o.start + o.width / 2);
    if (o.sill > 0.02) {
      const sillMat = texturedMaterial(textureCache, wallColorHex, "wall", o.width, o.sill, 0.85, wallMaterial);
      addGrowBox(wallGroup, animState, WALL_T, o.sill, o.width, 0, 0, z, sillMat, WALL_DELAY);
    }
    const headerBottom = o.sill + o.openH;
    const headerH = wallHeight - headerBottom;
    if (headerH > 0.02) {
      const headerMat = texturedMaterial(textureCache, wallColorHex, "wall", o.width, headerH, 0.85, wallMaterial);
      addGrowBox(wallGroup, animState, WALL_T, headerH, o.width, 0, headerBottom, z, headerMat, WALL_DELAY);
    }

    if (o.isDoor) {
      const doorMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.7 });
      addGrowBox(wallGroup, animState, 0.05, o.openH, o.width - 0.06, 0, 0, z, doorMat, FIXTURE_DELAY);
    } else {
      const glassMat = new THREE.MeshStandardMaterial({
        color: 0x9fd8e8, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.1, side: THREE.DoubleSide,
      });
      const mesh = addGrowBox(wallGroup, animState, 0.03, o.openH - 0.05, o.width - 0.05, 0, o.sill, z, glassMat, FIXTURE_DELAY);
      mesh.castShadow = false;
    }
  });
}

// بلاطة مسطحة بشكل مضلع حر (أرضية/سقف) من قائمة نقاط مطلقة — أول استخدام لـ THREE.Shape
// بكل الملف. الهندسة تُبنى ممركزة عمودياً حوالين الصفر المحلي (translate بنص السماكة سالب
// قبل الدوران) عشان تتوافق مع نفس آلية "النمو" (animState.meshes: scale.y + position.y)
// المستخدمة لكل صناديق BoxGeometry بالملف، بلا حاجة لمسار نمو خاص بالمضلعات
// holes (optional): array of absolute-coordinate point lists (same
// convention as `points` itself), each cut as an opening through the
// full thickness — used to punch a stairwell opening through a floor
// slab (see roomStairHoles above) without disturbing the common
// no-hole case any other caller of this function already relies on.
function buildFlatSlabGeometry(points, thickness, center, holes = []) {
  const shape = new THREE.Shape();
  points.forEach((p, i) => {
    const x = p.x - center.x, y = p.y - center.z;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  holes.forEach((holePts) => {
    const path = new THREE.Path();
    holePts.forEach((p, i) => {
      const x = p.x - center.x, y = p.y - center.z;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    path.closePath();
    shape.holes.push(path);
  });
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 1 });
  geometry.translate(0, 0, -thickness / 2);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function addGrowSlab(group, animState, geometry, material, bottomY, height, delay) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, bottomY + height / 2, 0);
  mesh.scale.y = 0.001;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  animState.meshes.push({ mesh, height, baseY: bottomY, delay });
  return mesh;
}

// Miter-join wall extension — the general-angle version of the WALL_T/2
// flat extension rebuildGroup's rectangular-room loop already applies at
// its (always 90°) corners (see its own "تمديد نصف سماكة الجدار" comment).
// Two walls of the same thickness meeting at a shared vertex, each
// extended along its OWN centerline direction past that vertex by this
// amount, exactly close the exterior gap with no overlap-beyond-the-
// corner — a closed-form result, not a guess: writing each wall's outer
// (same-side) edge as a line offset by WALL_T/2 from its centerline and
// solving for where the two outer edges meet gives
// e = (WALL_T/2) * tan(angle/2), where `angle` is the angle between the
// two directions FROM the shared vertex TOWARD each wall's other
// endpoint (0 < angle < π). At angle=90° this is exactly WALL_T/2,
// confirming it's the same fix already proven correct for rectangular
// rooms, just generalized.
//
// This is exact for angle >= ~90° (verified numerically for every
// interior angle a convex room corner can have, 90°-179°: no exterior
// gap at any distance from the vertex). For a genuinely acute corner
// (< 90°, unusual for a room but possible for a hand-drawn polygon or
// two standalone walls meeting at a sharp angle), a flat axis-aligned
// extension can only ever close the gap within a bounded radius of the
// vertex — true miter for an acute angle needs the wall's end FACE cut
// at an angle, not just a longer straight extension, which would need a
// custom (non-box) end-cap geometry. This still closes the gap right at
// the corner (a strict improvement over the previous zero-extension
// behavior, which always had a gap even at the vertex itself) and is a
// documented, deliberate approximation rather than a silent gap, same
// spirit as this file's other acknowledged simplifications (circular
// rooms as 24-gon approximations, flat-slab roofs, etc.).
//
// Capped at MITER_LIMIT * WALL_T for near-reversal corners (angle near
// π) — same "miter limit" every vector-graphics/CAD stroke renderer
// uses, past which an unbounded spike reads worse than a capped extension.
const MITER_LIMIT = 4;
export function miterExtension(dirFromVertexA, dirFromVertexB) {
  const dot = Math.max(-1, Math.min(1, dirFromVertexA.x * dirFromVertexB.x + dirFromVertexA.y * dirFromVertexB.y));
  const angle = Math.acos(dot);
  return Math.min((WALL_T / 2) * Math.tan(angle / 2), WALL_T * MITER_LIMIT);
}

// Unit direction from `from` toward `to` — the shared building block for
// every miterExtension call site below (a wall's own direction away from
// whichever of its endpoints is the shared vertex in question).
export function dirBetween(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

// miterExtension only makes sense at a CONVEX polygon vertex: the "angle
// between the two away-from-vertex directions" (acos always gives a value
// in [0,π]) matches the room's true interior angle there, and pushing each
// wall past the vertex closes the exterior gap. At a CONCAVE (reflex)
// vertex — a real, common case for L/T/U-shaped rooms, not an edge case —
// the same acos result is actually 360° minus the true (>180°) interior
// angle, so the "narrow wedge between the two directions" that the convex
// case leaves alone (correctly, since it's the room's own interior there)
// is instead the room's exterior notch at a concave vertex, while the wide
// wedge the extension targets is now the room's own open floor. Applying
// the formula there wouldn't close any real gap (straight axis-aligned
// extensions never reach into that narrow wedge at all) and would instead
// poke a stray wall stub into the room's floor area. So: classify each
// vertex by comparing its turn direction (incoming edge × outgoing edge)
// against the polygon's overall winding sign, and only extend convex ones.
export function polygonSignedArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
    sum += p1.x * p2.y - p2.x * p1.y;
  }
  return sum / 2;
}

export function isConvexVertex(pPrev, pVertex, pNext, windingSign) {
  const dIncoming = dirBetween(pPrev, pVertex);
  const dOutgoing = dirBetween(pVertex, pNext);
  const cross = dIncoming.x * dOutgoing.y - dIncoming.y * dOutgoing.x;
  return (cross >= 0) === (windingSign >= 0);
}

// قشرة غرفة حرة الشكل (جدران مايلة) — جدار لكل ضلع متتالٍ بالنقاط (بأبواب/نوافذ لو محفوظة
// لهاد الضلع بالذات عبر edge_index)، أرضية وسقف بنفس شكل المضلع فعلياً. البلاطة الإنشائية
// دايماً تُبنى (نفس مبدأ buildRoomRoof: تمنع فجوة مع الطابق يلي فوق)، وحافة (parapet)
// حوالين كل ضلع بس لو has_roof مفعّل (صلبة دايماً، بلا فتحات). الأثاث يُبنى منفصل (نقطة
// داخل مضلع لحالها بواجهة المخطط 2D، بلا حاجة لتغيير هون).
// الأجزاء المشتركة مع غرفة جارة بتُستثنى من هون وبتتبنى مرة وحدة بس بحلقة الحدود
// برَبْعها بـrebuildGroup — بلا فترات مشتركة (الحالة الغالبة) الحساب بيرجع الضلع كامل
// حرفياً (p1→p2)، فالسلوك بيضل مطابق تماماً لما كان قبل دمج الجدران. كل ضلع بيتمدد عند
// طرفيه الحقيقيين (رؤوس المضلع) بمقدار miterExtension حتى الزاوية المجاورة تنسد — مش عند
// نقطة قطع داخلية جديدة سببها حد مشترك جزئي (نفس قاعدة leftExt/rightExt بالحلقة المستطيلة).
function buildPolygonRoomShell(group, animState, textureCache, room, wallHeight, floorBaseY, wallColorHex, wallMaterial, center, needsSlabForFloorAbove, sharedRanges, hideRoofs = false, stairHoles = []) {
  const points = room.points;
  if (!points || points.length < 3) return;

  const floorGeo = buildFlatSlabGeometry(points, 0.06, center);
  const floorMat = texturedMaterial(textureCache, room.color, "floor", 4, 4, 0.9, room.floor_material);
  floorMat.side = THREE.DoubleSide;
  addGrowSlab(group, animState, floorGeo, floorMat, floorBaseY, 0.06, WALL_DELAY);

  // one miter extension per vertex (0 for concave/reflex ones — see
  // isConvexVertex's docs above), computed once up front since each vertex
  // is shared by two edges below
  const windingSign = Math.sign(polygonSignedArea(points)) || 1;
  const vertexExt = points.map((pt, i) => {
    const pPrev = points[(i - 1 + points.length) % points.length];
    const pNext = points[(i + 1) % points.length];
    if (!isConvexVertex(pPrev, pt, pNext, windingSign)) return 0;
    return miterExtension(dirBetween(pt, pPrev), dirBetween(pt, pNext));
  });

  for (let i = 0; i < points.length; i++) {
    const p1 = points[i], p2 = points[(i + 1) % points.length];
    const edgeLength = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const edgeOpenings = (room.openings || [])
      .filter((o) => o.edge_index === i)
      .map((o) => openingRowToShape(o, edgeLength, wallHeight));

    // miter extension at each true vertex this edge touches — p1 shared
    // with the previous edge, p2 shared with the next
    const startExt = vertexExt[i];
    const endExt = vertexExt[(i + 1) % points.length];

    const shared = sharedRanges?.get(wallRangeKey(room.id, null, i)) || [];
    complementRanges(shared, edgeLength).forEach((seg) => {
      const at = (d) => ({ x: p1.x + ((p2.x - p1.x) * d) / edgeLength, y: p1.y + ((p2.y - p1.y) * d) / edgeLength });
      // نفس قاعدة leftExt/rightExt بالحلقة المستطيلة: التمديد بس عند طرف يلامس فعلياً
      // رأس المضلع الحقيقي (0 أو edgeLength)، مش عند نقطة قطع داخلية سببها حد مشترك جزئي
      const leftExt = seg.start <= ADJ_EPS ? startExt : 0;
      const rightExt = seg.end >= edgeLength - ADJ_EPS ? endExt : 0;
      const segOpenings = edgeOpenings
        .filter((o) => o.start >= seg.start - 0.02 && o.start + o.width <= seg.end + 0.02)
        .map((o) => ({ ...o, start: o.start - seg.start + leftExt }));
      buildAngledWallSegment(group, animState, textureCache, wallColorHex, wallMaterial, at(seg.start - leftExt), at(seg.end + rightExt), wallHeight, floorBaseY, center, segOpenings);
    });
  }

  // نفس منطق buildRoomRoof: البلاطة لازمة دايماً بس لو في طابق فوق فعلاً بالمشروع، وإلا
  // بتتبع has_roof بالكامل (بلا سطح = مكشوفة فعلاً، بلا أي بلاطة)
  if (hideRoofs || (!room.has_roof && !needsSlabForFloorAbove)) return;

  const roofColor = new THREE.Color(wallColorHex).multiplyScalar(0.72);
  const roofHex = `#${roofColor.getHexString()}`;
  const roofGeo = buildFlatSlabGeometry(points, ROOF_T, center, stairHoles);
  const roofMat = texturedMaterial(textureCache, roofHex, "roof", 4, 4, 0.95);
  roofMat.side = THREE.DoubleSide;
  addGrowSlab(group, animState, roofGeo, roofMat, floorBaseY + wallHeight, ROOF_T, ROOF_DELAY);

  if (room.has_roof) {
    const parapetBottom = floorBaseY + wallHeight + ROOF_T;
    for (let i = 0; i < points.length; i++) {
      buildAngledWallSegment(group, animState, textureCache, roofHex, wallMaterial, points[i], points[(i + 1) % points.length], PARAPET_H, parapetBottom, center);
    }
  }
}

const WALL_SIDES = [
  { wall: "top", axis: "x", doorFallback: false },
  { wall: "bottom", axis: "x", doorFallback: true },
  { wall: "left", axis: "z", doorFallback: false },
  { wall: "right", axis: "z", doorFallback: false },
];

// تنظيف عودي (recursive) — لازم لأنه جدران الغرف الحرة (buildAngledWallSegment) بتُبنى جوا
// Three.Group وسيطة (بعكس كل صناديق الملف التانية يلي بتنضاف كأطفال مباشرين لـ group)؛
// حلقة تنظيف مستوى-واحد قديمة ما كانت رح تتخلص من صندوق الجدار الجوّاني (الـ Group نفسها
// ما إلها .geometry)، فكانت رح تسرّب geometry/material مع كل rebuild
function disposeDeep(obj) {
  obj.geometry?.dispose();
  if (obj.material) {
    obj.material.map?.dispose();
    obj.material.normalMap?.dispose();
    obj.material.dispose();
  }
  while (obj.children.length) {
    disposeDeep(obj.children.pop());
  }
}

// هل في غرفة فعلياً بالطابق يلي فوق بتتراكب مع مربط إحاطة هاد الغرفة (bounding box)؟ —
// فحص دقيق لكل غرفة لحالها، بدل فحص "في طابق أعلى بالمشروع" العام يلي كان بيغلط لو كانت
// الغرفة الحالية مش واقعة تحت أي غرفة فعلياً (بلكونة جانبية بمبنى متعدد الطوابق مثلاً)
export function roomHasOverlapAbove(room, rooms) {
  const floorAbove = (room.floor ?? 0) + 1;
  const x0 = room.gx, x1 = room.gx + room.gw, y0 = room.gy, y1 = room.gy + room.gh;
  return rooms.some((other) => {
    if (other === room || (other.floor ?? 0) !== floorAbove) return false;
    const ox0 = other.gx, ox1 = other.gx + other.gw, oy0 = other.gy, oy1 = other.gy + other.gh;
    return x0 < ox1 && x1 > ox0 && y0 < oy1 && y1 > oy0;
  });
}

/**
 * @param {THREE.Group} group
 * @param {Room[]} rooms
 * @param {Stair[]} stairs
 * @param {number} wallHeight
 * @param {string} wallColor
 * @param {{ x: number, z: number }} center
 * @param {any} animState
 * @param {Map<string, THREE.Texture>} textureCache
 * @param {string} [wallMaterialDefault]
 * @param {{ hideRoofs?: boolean, floorGap?: number, columns?: Column[], showFoundation?: boolean }} [options] وضع "بيت الدمية": بلا أسقف
 *   (بتشوف جوا كل غرفة من فوق) وبفراغ بين الطوابق. القيم الافتراضية = البناء الطبيعي تماماً،
 *   فكل نداء قديم بيضل يعطي نفس النتيجة حرفياً. columns اختياري بالمثل (مصفوفة فارغة
 *   افتراضياً) فمافي تغيير بالسلوك القديم إذا ما انمرر. showFoundation افتراضياً true
 *   (القواعد ظاهرة تلقائياً إذا ما انمرر هاد الخيار أصلاً)
 */
// Same miter-join idea as buildPolygonRoomShell's vertices, but for the
// standalone walls[] list, which isn't an ordered loop — any two (or more)
// walls can share an endpoint by coincidence (the user drew them to meet
// there; both ends are grid-snapped while drawing, so two walls "meant" to
// touch land on the exact same coordinate). For each wall end, find every
// OTHER wall on the same floor whose own endpoint sits within
// WALL_JOIN_SNAP of it, and extend by the largest of the pairwise
// miterExtension values needed against any of them (if 3+ walls meet at
// one point, this doesn't solve the full junction — it's a safe
// over-extend rather than attempting that geometry, same "better an
// honest approximation than a gap" tradeoff as the acute-angle case
// above). An end with no match at all (a wall's free, unconnected end)
// keeps its flat cap — extension 0, unchanged from before. A standalone
// wall's endpoint can ALSO land on a room's own corner vertex (not just
// another standalone wall) — handled the same way, against the anchors
// roomCornerAnchors below builds from every room's own corners.
// Anchors a standalone wall's endpoint can also join against: every TRUE
// corner vertex of every room (a rect room's 4 corners, or a polygon
// room's own vertices), each paired with the direction(s) of the room
// wall(s) that actually meet there. A standalone wall ending exactly at
// one of these — not just somewhere along a room wall's straight run, see
// below — needs the same miter-style extension two standalone walls need
// at a shared endpoint, since both walls genuinely terminate/turn there.
// Concave (reflex) polygon vertices are skipped, same reasoning as
// isConvexVertex's docs: there's no real gap to close there, and this
// formula would instead poke a stray wall stub into the room's own floor.
//
// A standalone wall ending partway along a room wall's straight run
// instead (a T-junction, not at a corner) needs NO extension at all, at
// any approach angle — empirically verified (coverage-sampled a thin ring
// around the junction for approach angles 0-75° off perpendicular, zero
// gaps every time): the room wall's own box already covers its full
// thickness band continuously through that point regardless of the
// standalone wall, so unlike a true corner there's no open reflex wedge
// to begin with. Extending there anyway would only risk poking a wall
// stub out the room wall's far side. So T-junctions are intentionally
// left alone — not a gap, nothing to fix.
export function roomCornerAnchors(rooms) {
  const anchors = [];
  rooms.forEach((r) => {
    const floor = r.floor ?? 0;
    if (r.points && r.points.length >= 3) {
      const pts = r.points;
      const windingSign = Math.sign(polygonSignedArea(pts)) || 1;
      pts.forEach((pt, i) => {
        const pPrev = pts[(i - 1 + pts.length) % pts.length];
        const pNext = pts[(i + 1) % pts.length];
        if (!isConvexVertex(pPrev, pt, pNext, windingSign)) return;
        anchors.push({ x: pt.x, y: pt.y, floor, dirs: [dirBetween(pt, pPrev), dirBetween(pt, pNext)] });
      });
    } else {
      const corners = [
        { x: r.gx, y: r.gy }, { x: r.gx + r.gw, y: r.gy },
        { x: r.gx + r.gw, y: r.gy + r.gh }, { x: r.gx, y: r.gy + r.gh },
      ];
      corners.forEach((c, i) => {
        const prev = corners[(i - 1 + corners.length) % corners.length];
        const next = corners[(i + 1) % corners.length];
        anchors.push({ x: c.x, y: c.y, floor, dirs: [dirBetween(c, prev), dirBetween(c, next)] });
      });
    }
  });
  return anchors;
}

const WALL_JOIN_SNAP = 0.01; // meters
export function computeWallJoinExtensions(wallsList, rooms = []) {
  const ext = new Map();
  wallsList.forEach((w) => ext.set(w.id, { startExt: 0, endExt: 0 }));
  const endsOf = (w) => [
    { end: "start", pt: { x: w.x1, y: w.y1 }, other: { x: w.x2, y: w.y2 } },
    { end: "end", pt: { x: w.x2, y: w.y2 }, other: { x: w.x1, y: w.y1 } },
  ];
  const anchors = roomCornerAnchors(rooms);
  for (let i = 0; i < wallsList.length; i++) {
    const wi = wallsList[i], floorI = wi.floor ?? 0;
    endsOf(wi).forEach((endI) => {
      let maxExt = 0;
      for (let j = 0; j < wallsList.length; j++) {
        if (j === i) continue;
        const wj = wallsList[j];
        if ((wj.floor ?? 0) !== floorI) continue;
        endsOf(wj).forEach((endJ) => {
          if (Math.hypot(endJ.pt.x - endI.pt.x, endJ.pt.y - endI.pt.y) > WALL_JOIN_SNAP) return;
          const dirA = dirBetween(endI.pt, endI.other);
          const dirB = dirBetween(endJ.pt, endJ.other);
          maxExt = Math.max(maxExt, miterExtension(dirA, dirB));
        });
      }
      anchors.forEach((anchor) => {
        if (anchor.floor !== floorI) return;
        if (Math.hypot(anchor.x - endI.pt.x, anchor.y - endI.pt.y) > WALL_JOIN_SNAP) return;
        const dirA = dirBetween(endI.pt, endI.other);
        anchor.dirs.forEach((dirB) => {
          maxExt = Math.max(maxExt, miterExtension(dirA, dirB));
        });
      });
      ext.get(wi.id)[endI.end === "start" ? "startExt" : "endExt"] = maxExt;
    });
  }
  return ext;
}

export function rebuildGroup(group, rooms, stairs, wallHeight, wallColor, center, animState, textureCache, wallMaterialDefault = "plaster", options = {}) {
  const hideRoofs = !!options.hideRoofs;
  const floorGap = options.floorGap ?? 0;
  const columns = options.columns || [];
  const walls = options.walls || [];
  const showFoundation = options.showFoundation !== false;
  while (group.children.length) {
    disposeDeep(group.children.pop());
  }
  animState.meshes = [];

  const rectRooms = rooms.filter((r) => !r.points);
  const boundaries = computeSharedBoundaries(rectRooms);
  const polyBoundaries = computePolygonSharedBoundaries(rooms);
  // خريطة وحدة للمسارين — الجزء المستطيل من حد حر↔مستطيل بينخصم من جدار المستطيل عبر
  // نفس منطق complementRanges الموجود، بلا أي فرع إضافي بحلقة المستطيلات
  const sharedRanges = addPolygonSharedRanges(sharedWallRanges(boundaries), polyBoundaries);
  const stairsMinTopFloor = Math.max(0, ...(stairs || []).map((s) => (s.floor ?? 0) + 1), ...walls.map((w) => w.floor ?? 0));
  const floorBaseYMap = computeFloorBaseYMap(rooms, wallHeight, stairsMinTopFloor, floorGap);

  rooms.forEach((r) => {
    const floorNum = r.floor ?? 0;
    const floorBaseY = floorBaseYMap.get(floorNum);
    const roomWallHeight = r.wall_height ?? wallHeight;
    const roomWallColor = r.wall_color ?? wallColor;
    const roomWallMaterial = r.wall_material ?? wallMaterialDefault;
    const needsSlabForFloorAbove = roomHasOverlapAbove(r, rooms);
    const stairHoles = needsSlabForFloorAbove ? roomStairHoles(r, stairs, floorBaseYMap) : [];

    if (r.points) {
      buildPolygonRoomShell(group, animState, textureCache, r, roomWallHeight, floorBaseY, roomWallColor, roomWallMaterial, center, needsSlabForFloorAbove, sharedRanges, hideRoofs, stairHoles);
      return;
    }

    const cx = r.gx + r.gw / 2 - center.x;
    const cz = r.gy + r.gh / 2 - center.z;

    const floorMat = texturedMaterial(textureCache, r.color, "floor", r.gw, r.gh, 0.9, r.floor_material);
    const floor = new THREE.Mesh(new THREE.BoxGeometry(r.gw, 0.06, r.gh), floorMat);
    floor.position.set(cx, floorBaseY + 0.03, cz);
    floor.receiveShadow = true;
    group.add(floor);

    const x0 = r.gx - center.x, x1 = r.gx + r.gw - center.x;
    const z0 = r.gy - center.z, z1 = r.gy + r.gh - center.z;

    // كل ضلع من الغرفة: نبني بس الأجزاء غير المشتركة (remainder) — الجزء المتراكب مع
    // جار بيتبنى مرة وحدة بس بالحلقة تحت (boundaries.forEach)، مش هون كمان
    WALL_SIDES.forEach(({ wall, axis, doorFallback }) => {
      const trueFullLen = axis === "x" ? r.gw : r.gh;
      const baseWorld = axis === "x" ? x0 : z0;
      const fixedWorld = wall === "top" ? z0 : wall === "bottom" ? z1 : wall === "left" ? x0 : x1;

      const shared = sharedRanges.get(`${r.id}:${wall}`) || [];
      const remainder = complementRanges(shared, trueFullLen);
      if (remainder.length === 0) return; // الضلع كامل مشترك — بيتبنى بالحلقة تحت

      const resolved = resolveWallOpenings(r.openings, wall, trueFullLen, roomWallHeight, doorFallback);

      remainder.forEach((seg) => {
        // تمديد نصف سماكة الجدار بس عند طرف يلامس فعلياً زاوية الغرفة الحقيقية (0 أو الطول
        // الكامل) — مش عند نقطة قطع داخلية جديدة سببها حد مشترك جزئي (وإلا بيصير تراكب/فجوة)
        const leftExt = seg.start <= ADJ_EPS ? WALL_T / 2 : 0;
        const rightExt = seg.end >= trueFullLen - ADJ_EPS ? WALL_T / 2 : 0;
        const wallLength = (seg.end - seg.start) + leftExt + rightExt;
        const u0 = baseWorld + seg.start - leftExt;

        const segOpenings = resolved
          .filter((o) => o.start >= seg.start - 0.02 && o.start + o.width <= seg.end + 0.02)
          .map((o) => ({ ...o, start: o.start - seg.start + leftExt }));

        buildWall(group, animState, textureCache, roomWallColor, roomWallMaterial, {
          axis, u0, fixed: fixedWorld, wallLength, wallHeight: roomWallHeight, floorBaseY, openings: segOpenings,
        });
      });
    });

    buildRoomRoof(group, animState, textureCache, r, roomWallHeight, floorBaseY, roomWallColor, roomWallMaterial, cx, cz, !hideRoofs && !!r.has_roof, !hideRoofs && needsSlabForFloorAbove, center, stairHoles);

    (r.furniture || []).forEach((f) => {
      buildFurnitureItem(group, animState, textureCache, f, r.gx + Number(f.x) - center.x, r.gy + Number(f.y) - center.z, floorBaseY);
    });
  });

  // جدار واحد مشترك لكل جزء متراكب فعلياً بين غرفتين — الأبواب من الغرفتين تضل ظاهرة، النوافذ بتختفي
  boundaries.forEach((bnd) => {
    const { room: ra, wall: wallA } = bnd.a;
    const { room: rb, wall: wallB } = bnd.b;
    const floorBaseY = floorBaseYMap.get(ra.floor ?? 0);
    const roomWallHeight = ra.wall_height ?? wallHeight;
    const roomWallColor = ra.wall_color ?? wallColor;
    const roomWallMaterial = ra.wall_material ?? wallMaterialDefault;
    const x0 = ra.gx - center.x, x1 = ra.gx + ra.gw - center.x;
    const z0 = ra.gy - center.z, z1 = ra.gy + ra.gh - center.z;

    const axis = (wallA === "left" || wallA === "right") ? "z" : "x";
    const trueFullLenA = axis === "z" ? ra.gh : ra.gw;
    const trueFullLenB = axis === "z" ? rb.gh : rb.gw;
    const baseA = axis === "z" ? ra.gy : ra.gx;
    const baseB = axis === "z" ? rb.gy : rb.gx;
    const baseWorld = axis === "z" ? z0 : x0;
    const fixed = axis === "z" ? (wallA === "right" ? x1 : x0) : (wallA === "bottom" ? z1 : z0);

    const ovStartLocal = bnd.start - baseA;
    const ovEndLocal = bnd.end - baseA;
    const leftExt = ovStartLocal <= ADJ_EPS ? WALL_T / 2 : 0;
    const rightExt = ovEndLocal >= trueFullLenA - ADJ_EPS ? WALL_T / 2 : 0;
    const wallLength = (ovEndLocal - ovStartLocal) + leftExt + rightExt;
    const u0 = baseWorld + ovStartLocal - leftExt;

    // أبواب الغرفتين على هاد الضلع، بس يلي مركزها واقع فعلياً جوا الجزء المشترك (مش أي باب
    // على نفس الضلع — ممكن يكون فيه باب تاني بالجزء المتبقي غير المشترك)
    const doorsIn = (room, wall, base, trueFullLen) =>
      (room.openings || [])
        .filter((o) => o.wall === wall && o.kind === "door")
        .filter((o) => {
          const absCenter = base + Number(o.position);
          const w = resolveOpeningWidth(o);
          return absCenter - w / 2 >= bnd.start - 0.02 && absCenter + w / 2 <= bnd.end + 0.02;
        })
        .map((o) => {
          const shape = openingRowToShape(o, trueFullLen, roomWallHeight);
          return { ...shape, start: base + shape.start - bnd.start + leftExt };
        });

    const merged = dedupeDoorShapes([
      ...doorsIn(ra, wallA, baseA, trueFullLenA),
      ...doorsIn(rb, wallB, baseB, trueFullLenB),
    ]);

    buildWall(group, animState, textureCache, roomWallColor, roomWallMaterial, { axis, u0, fixed, wallLength, wallHeight: roomWallHeight, floorBaseY, openings: merged });
  });

  // جدار واحد مشترك لكل جزء متراكب بين غرفة حرة وجارتها (حرة أو مستطيلة) — نفس قاعدة
  // المسار المستطيل: أبواب الغرفتين تضل ظاهرة، والنوافذ ما بتنوجد أصلاً على جدار مشترك
  // (hitTestWalls بتمنع وضعها عليه)
  polyBoundaries.forEach((bnd) => {
    const ra = bnd.a.room;
    const floorBaseY = floorBaseYMap.get(ra.floor ?? 0);
    const roomWallHeight = ra.wall_height ?? wallHeight;
    const roomWallColor = ra.wall_color ?? wallColor;
    const roomWallMaterial = ra.wall_material ?? wallMaterialDefault;

    // موضع الباب بإحداثي الجزء المشترك (الصفر عند bnd.p1): جانب A ماشي بنفس اتجاهه،
    // وجانب B ممكن يكون معاكس — غرفتان متجاورتان بيلفّوا بعكس بعض على حدهم المشترك
    const doorsOn = (side, isB) =>
      (side.room.openings || [])
        .filter((o) => (side.edgeIndex != null ? o.edge_index === side.edgeIndex : o.wall === side.wall) && o.kind === "door")
        .map((o) => openingRowToShape(o, side.edgeLength, roomWallHeight))
        .filter((sh) => sh.start >= side.start - 0.02 && sh.start + sh.width <= side.end + 0.02)
        .map((sh) => ({
          ...sh,
          start: isB && bnd.flipped ? side.end - (sh.start + sh.width) : sh.start - side.start,
        }));

    const merged = dedupeDoorShapes([...doorsOn(bnd.a, false), ...doorsOn(bnd.b, true)]);
    buildAngledWallSegment(group, animState, textureCache, roomWallColor, roomWallMaterial, bnd.p1, bnd.p2, roomWallHeight, floorBaseY, center, merged);
  });

  (stairs || []).forEach((s) => {
    const floorNum = s.floor ?? 0;
    const floorBaseY = floorBaseYMap.get(floorNum);
    const floorToFloorHeight = floorBaseYMap.get(floorNum + 1) - floorBaseY;
    if (!(floorToFloorHeight > 0)) return;
    const worldX = Number(s.x) - center.x, worldZ = Number(s.y) - center.z;
    buildStaircase(group, animState, textureCache, s, floorToFloorHeight, worldX, worldZ, floorBaseY, wallColor);
  });

  columns.forEach((c) => {
    const floorNum = c.floor ?? 0;
    const floorBaseY = floorBaseYMap.get(floorNum);
    if (floorBaseY == null) return;
    const columnHeight = c.height ?? wallHeight;
    const size = c.size ?? COLUMN_SIZE;
    const worldX = Number(c.x) - center.x, worldZ = Number(c.y) - center.z;
    const mat = texturedMaterial(textureCache, "#9a9a9a", "wall", size, columnHeight, 0.85, "concrete");
    addGrowBox(group, animState, size, columnHeight, size, worldX, floorBaseY, worldZ, mat, WALL_DELAY);

    // Isolated/pad footing — the wider concrete base a ground-floor column
    // actually bears on, same sizing convention as the strip footing under
    // the exterior walls (FOUNDATION_OVERHANG/DEPTH): the real dimension is
    // a structural calculation from the column's load and the soil's
    // bearing capacity, so this is a representative visual pad, not that
    // calculation. Upper floors' columns already rest on the floor slab
    // below them, not directly on soil, so this only applies at floor 0.
    if (showFoundation && floorNum === 0) {
      const padSize = size + FOUNDATION_OVERHANG * 2;
      const padMat = texturedMaterial(textureCache, "#8d8d8d", "wall", padSize, FOUNDATION_DEPTH, 0.9, "concrete");
      addGrowBox(group, animState, padSize, FOUNDATION_DEPTH, padSize, worldX, floorBaseY - FOUNDATION_DEPTH, worldZ, padMat, WALL_DELAY);
    }
  });

  // Standalone wall segments — not part of any room's own edges, drawn
  // directly from their two endpoints the same way a free-form room's
  // angled edges are (buildAngledWallSegment already handles any angle,
  // not just axis-aligned walls). Its own openings (doors/windows placed
  // directly on this wall, not tied to any room) cut the same pillar/
  // header gaps a room wall's openings do — openingRowToShape doesn't
  // care whether the wall belongs to a room or not. Each end is extended
  // past its drawn endpoint (same miter-join math as a room's own
  // corners) whenever another wall was drawn to meet it there.
  const wallJoinExt = computeWallJoinExtensions(walls, rooms);
  walls.forEach((wseg) => {
    const floorNum = wseg.floor ?? 0;
    const floorBaseY = floorBaseYMap.get(floorNum);
    if (floorBaseY == null) return;
    const segWallHeight = wseg.height ?? wallHeight;
    const segWallColor = wseg.color ?? wallColor;
    const segWallMaterial = wseg.material ?? wallMaterialDefault;
    const segLength = Math.hypot(wseg.x2 - wseg.x1, wseg.y2 - wseg.y1);
    const { startExt, endExt } = wallJoinExt.get(wseg.id) || { startExt: 0, endExt: 0 };
    const dir = dirBetween({ x: wseg.x1, y: wseg.y1 }, { x: wseg.x2, y: wseg.y2 });
    const p1 = { x: wseg.x1 - dir.x * startExt, y: wseg.y1 - dir.y * startExt };
    const p2 = { x: wseg.x2 + dir.x * endExt, y: wseg.y2 + dir.y * endExt };
    const segOpenings = (wseg.openings || []).map((o) => {
      const shape = openingRowToShape(o, segLength, segWallHeight);
      return { ...shape, start: shape.start + startExt };
    });
    buildAngledWallSegment(
      group, animState, textureCache, segWallColor, segWallMaterial,
      p1, p2, segWallHeight, floorBaseY, center, segOpenings
    );
  });

  if (showFoundation) {
    const fp = foundationFootprint(rooms, 0);
    const groundFloorBaseY = floorBaseYMap.get(0);
    if (fp && groundFloorBaseY != null) {
      const w = (fp.maxX - fp.minX) + FOUNDATION_OVERHANG * 2;
      const d = (fp.maxY - fp.minY) + FOUNDATION_OVERHANG * 2;
      const cx = (fp.minX + fp.maxX) / 2 - center.x;
      const cz = (fp.minY + fp.maxY) / 2 - center.z;
      const mat = texturedMaterial(textureCache, "#8d8d8d", "wall", w, FOUNDATION_DEPTH, 0.9, "concrete");
      addGrowBox(group, animState, w, FOUNDATION_DEPTH, d, cx, groundFloorBaseY - FOUNDATION_DEPTH, cz, mat, WALL_DELAY);
    }
  }

  animState.progress = 0;
  animState.playing = true;
}
