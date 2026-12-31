import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import Viewport3D from './Viewport3D.jsx';
import PlanEditor2D from './PlanEditor2D.jsx';
import Toolbar from './Toolbar.jsx';
import {
  IconBack, IconEye, IconCamera, IconLayers, IconPalette, IconDownload, IconFileCode, IconBox,
  IconClipboardList, IconShieldCheck, IconCalculator, IconSparkles, IconVideo, IconShare, IconHistory, IconSave,
  IconSettings, IconChevronDown
} from './icons.jsx';
// Lazy-loaded: each of these only mounts after a user opens it (every
// one below is behind a `{showX && <Modal/>}` conditional, never
// rendered on initial load), and each pulls in its own report/estimate
// lib module (structuralEstimate.js, lintelEstimate.js,
// clashDetection.js, scheduleExport.js) that would otherwise sit unused
// in the initial bundle a phone has to download and parse just to open
// the editor at all. fallback={null} on each Suspense boundary below
// — these are small chunks, so a visible loading state would be more
// distracting than the brief gap it covers.
const PhotoRealModal = lazy(() => import('./PhotoRealModal.jsx'));
const OpeningsScheduleModal = lazy(() => import('./OpeningsScheduleModal.jsx'));
const ClashReportModal = lazy(() => import('./ClashReportModal.jsx'));
const StructuralReportModal = lazy(() => import('./StructuralReportModal.jsx'));
const ShareModal = lazy(() => import('./ShareModal.jsx'));
const VersionHistoryModal = lazy(() => import('./VersionHistoryModal.jsx'));
const VideoWalkthroughModal = lazy(() => import('./VideoWalkthroughModal.jsx'));
import { useProjectStore, createStair, createColumn, createWall, nextId, DEFAULT_BUILDING_ID } from '../state/projectStore.js';
import { restoreProjectVersion } from '../api/client.js';
import { getRoomType, BALCONY_WALL_HEIGHT } from '../lib/roomTypes.js';
import { exportPlanImage } from '../lib/exportPlan.js';
import { exportFloorsToDxf } from '../lib/dxfExport.js';
import { exportProjectToIfc } from '../lib/ifcExport.js';
import { floorLabel } from '../lib/planGeometry.js';
import { resizeDataUrl } from '../lib/thumbnail.js';
import { MATERIALS } from '../lib/materials.js';

const THUMBNAIL_W = 320;
const THUMBNAIL_H = 200;

// Every header action used to be an identical flat text button regardless of
// whether it was a view toggle, an export, a report, or an AI tool —
// readable one at a time, but as a whole row it read as an undifferentiated
// wall of buttons (confirmed by a real screenshot of the desktop editor).
// This one shared button renders an icon + label consistently, and
// groupDividerStyle below puts a light vertical rule between each logical
// cluster (view/export/reports/AI/save), so the groups read as groups
// without needing a background color per section.
// compact: icon-only (no visible label) for secondary/less-frequent actions
// — the full label still appears as a hover tooltip (`title`) and as the
// accessible name (`aria-label`), it's just not permanently taking up row
// width. Added after real-device feedback: icon + full label on every
// button made each one wider than before, so the row wrapped to *more*
// lines than the plain-text version it replaced, not fewer.
function ActionButton({ icon: Icon, onClick, title, children, prominent, compact }) {
  const label = typeof children === 'string' ? children : null;
  // compact drops the visible label, so the tooltip has to carry it —
  // combined with any extra explanatory `title` (e.g. the photoreal
  // button's credit-cost note) rather than letting one override the other.
  const tooltip = compact ? [label, title].filter(Boolean).join(' — ') : title;
  return (
    <button
      type="button"
      onClick={onClick}
      title={tooltip}
      aria-label={compact ? label : undefined}
      style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: compact ? '8px 10px' : '8px 13px', borderRadius: 8,
        border: prominent ? 'none' : '1px solid #d1d5db',
        background: prominent ? '#c9a96e' : '#fff',
        color: prominent ? '#1b1e22' : '#374151',
        fontWeight: prominent ? 800 : 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap', flex: '0 0 auto'
      }}
    >
      {Icon && <Icon />}
      {!compact && children}
    </button>
  );
}

const groupDividerStyle = { width: 1, alignSelf: 'stretch', minHeight: 20, background: '#e5e7eb', flex: '0 0 auto' };

// Collapses a whole logical group (Export, Reports, AI & collaboration)
// behind ONE button + dropdown, instead of every action in the group
// sitting in the header row as its own always-visible button. The
// header row used to need a divider between each such group just so
// they read as groups at all (see ActionButton's own comment above) —
// three dropdown triggers read as three groups on their own, without
// needing that visual crutch or the row space every individual button
// cost. Each item can set `disabled` directly (e.g. Share hidden
// entirely for a non-owner is still handled by the caller filtering
// items out, same as before — this only disables an item that should
// stay visible but not clickable, which none of the three groups below
// currently need, but the option costs nothing to support here).
function HeaderMenu({ icon: Icon, label, items }) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  // The trigger lives in the header's own horizontally-scrolling row on
  // narrow screens (overflowX: 'auto'), which clips any `position:
  // absolute` child placed below it — the dropdown was opening (the state
  // toggled fine) but rendering invisible, clipped by that ancestor,
  // exactly like a plain CSS `overflow: hidden` would. Portaled to
  // <body> instead, positioned from the trigger's own viewport rect, so
  // it escapes that clipping and renders on top of everything regardless
  // of which scrollable container the trigger sits in.
  useEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setMenuPos({ top: rect.bottom + 4, left: rect.left });

    function onDocPointerDown(e) {
      if (
        (triggerRef.current && triggerRef.current.contains(e.target)) ||
        (menuRef.current && menuRef.current.contains(e.target))
      ) return;
      setOpen(false);
    }
    function onKeyDown(e) {
      if (e.key === 'Escape') setOpen(false);
    }
    // The trigger's own row scrolling (or the page resizing) would leave
    // the portaled menu pointing at a stale position, so just close it
    // rather than track and re-measure on every scroll tick.
    function onScrollOrResize() { setOpen(false); }
    document.addEventListener('mousedown', onDocPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDocPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  return (
    <div style={{ flex: '0 0 auto' }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          display: 'flex', alignItems: 'center', gap: 6, padding: '8px 11px', borderRadius: 8,
          border: '1px solid #d1d5db', background: open ? '#f3f4f6' : '#fff', color: '#374151',
          fontWeight: 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap'
        }}
      >
        <Icon /> {label} <IconChevronDown style={{ width: 12, height: 12 }} />
      </button>
      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed', top: menuPos.top, left: menuPos.left, minWidth: 220, zIndex: 1000,
            background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, boxShadow: '0 10px 30px -10px rgba(17,24,39,0.25)',
            padding: 6, display: 'flex', flexDirection: 'column', gap: 2
          }}
        >
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              disabled={item.disabled}
              onClick={() => { setOpen(false); item.onClick(); }}
              title={item.title}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 6, border: 'none',
                background: 'none', color: item.disabled ? '#9ca3af' : '#1b1e22', fontWeight: 600, fontSize: 13,
                textAlign: 'start', cursor: item.disabled ? 'default' : 'pointer', width: '100%'
              }}
              onMouseEnter={(e) => { if (!item.disabled) e.currentTarget.style.background = '#f3f4f6'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; }}
            >
              <item.icon /> {item.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

export default function EditorView({
  initialProject, projectId, isOwner = true, ownerEmail, collaborators = [], lastEditedBy,
  onInvite, onRemoveCollaborator, onBack, onSave, t
}) {
  const { project, rooms, stairs, columns, walls, canUndo, canRedo, actions } = useProjectStore(initialProject);
  const standard = project.code_standard || 'irc';
  // project/rooms/stairs/columns/walls are all replaced wholesale (new
  // references) by the reducer on every real edit, and left untouched by
  // anything that doesn't change them (undo/redo included, since those
  // also just assign a new object) -- so a plain reference check against
  // whatever was live at the last successful save is enough to know
  // there's something an exit would throw away, with no need to
  // serialize or deep-compare the project on every render.
  const savedSnapshotRef = useRef({ project, rooms, stairs, columns, walls });
  const dirty = (
    savedSnapshotRef.current.project !== project ||
    savedSnapshotRef.current.rooms !== rooms ||
    savedSnapshotRef.current.stairs !== stairs ||
    savedSnapshotRef.current.columns !== columns ||
    savedSnapshotRef.current.walls !== walls
  );

  useEffect(() => {
    function onBeforeUnload(e) {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  function handleBackClick() {
    if (dirty && !window.confirm(t('You have unsaved changes. Leave anyway?'))) return;
    onBack();
  }
  const [mode, setMode] = useState('select');
  const [activeFloor, setActiveFloor] = useState(0);
  // A legacy (pre-multi-building) project has no project.buildings array at
  // all — synthesize the one implicit building its rooms already belong to,
  // seeded from the project-wide floor_count it used before buildings had
  // their own. This fallback array is only ever written back to the project
  // (via actions.setMeta) the first time the user actually touches the
  // Buildings UI — same lazy-materialization pattern as floor_count itself.
  const buildings = (project.buildings && project.buildings.length)
    ? project.buildings
    : [{ id: DEFAULT_BUILDING_ID, name: 'Building 1', x: 0, z: 0, floor_count: project.floor_count || 1 }];
  const [activeBuilding, setActiveBuilding] = useState(() => buildings[0].id);
  const buildingMap = {};
  buildings.forEach((b) => { buildingMap[b.id] = b; });
  // Resolves a room/stair/column/wall to the building it actually belongs
  // to, falling back to the first building for legacy data (no `building`
  // field) or a stale id (e.g. after restoring an older version).
  function resolveBuildingId(entity) {
    return (entity.building && buildingMap[entity.building]) ? entity.building : buildings[0].id;
  }
  const activeBuildingObj = buildingMap[activeBuilding] || buildings[0];
  const buildingRooms = rooms.filter((r) => resolveBuildingId(r) === activeBuilding);
  const buildingStairs = stairs.filter((s) => resolveBuildingId(s) === activeBuilding);
  const buildingColumns = columns.filter((c) => resolveBuildingId(c) === activeBuilding);
  const buildingWalls = walls.filter((w) => resolveBuildingId(w) === activeBuilding);
  // The 3D viewport shows the whole site at once (every building together,
  // the actual payoff of a multi-building project) — each building's
  // rooms/stairs/columns/walls shifted by that building's site x/z offset.
  // Buildings at the default (0,0) offset — true for every legacy
  // single-building project — shift by nothing, so this is a no-op there.
  const worldRooms = rooms.map((r) => {
    const b = buildingMap[resolveBuildingId(r)];
    if (!b.x && !b.z) return r;
    const dx = b.x || 0, dz = b.z || 0;
    const shifted = { ...r, gx: r.gx + dx, gy: r.gy + dz };
    if (r.points) shifted.points = r.points.map((p) => ({ x: p.x + dx, y: p.y + dz }));
    return shifted;
  });
  const worldStairs = stairs.map((s) => {
    const b = buildingMap[resolveBuildingId(s)];
    return (b.x || b.z) ? { ...s, x: s.x + (b.x || 0), y: s.y + (b.z || 0) } : s;
  });
  const worldColumns = columns.map((c) => {
    const b = buildingMap[resolveBuildingId(c)];
    return (b.x || b.z) ? { ...c, x: c.x + (b.x || 0), y: c.y + (b.z || 0) } : c;
  });
  const worldWalls = walls.map((w) => {
    const b = buildingMap[resolveBuildingId(w)];
    return (b.x || b.z)
      ? { ...w, x1: w.x1 + (b.x || 0), y1: w.y1 + (b.z || 0), x2: w.x2 + (b.x || 0), y2: w.y2 + (b.z || 0) }
      : w;
  });

  function handleAddBuilding() {
    const newBuilding = { id: nextId('building'), name: 'Building ' + (buildings.length + 1), x: buildings.length * 15, z: 0, floor_count: 1 };
    actions.setMeta({ buildings: [...buildings, newBuilding] });
    setActiveBuilding(newBuilding.id);
    setActiveFloor(0);
  }

  function handleRenameBuilding(id, name) {
    actions.setMeta({ buildings: buildings.map((b) => (b.id === id ? { ...b, name } : b)) });
  }

  function handleMoveBuildingSite(id, x, z) {
    actions.setMeta({ buildings: buildings.map((b) => (b.id === id ? { ...b, x, z } : b)) });
  }
  const [selectedRoomId, setSelectedRoomId] = useState(null);
  const [selectedOpening, setSelectedOpening] = useState(null);
  const [selectedStairId, setSelectedStairId] = useState(null);
  const [selectedColumnId, setSelectedColumnId] = useState(null);
  const [selectedWallId, setSelectedWallId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  // Defaults to ON while actively editing — seeing the inside of the room
  // you just drew is far more useful than a closed, roofed box from above
  // (which is what "off" looks like until there's more than one floor).
  // Still a toggle: switching it off shows the closed exterior massing.
  const [dollhouse, setDollhouse] = useState(true);
  const [renderView, setRenderView] = useState(false);
  const [showFoundation, setShowFoundation] = useState(true);
  // These used to live as inline controls in the header's action row —
  // moved into their own collapsible sidebar (below) since that row was
  // already resorting to horizontal scrolling on narrow screens just to
  // fit everything (see the flexBasis comment further down). Defaults to
  // open on a wide screen (room for it beside the canvas) and closed on
  // a narrow one (where it would otherwise eat into the already-tight
  // 2D/3D stack) — same screen-width judgment call the rest of this file
  // already makes via isNarrow.
  const [showSettingsPanel, setShowSettingsPanel] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 900 : true));
  const [showPhotoReal, setShowPhotoReal] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showClashReport, setShowClashReport] = useState(false);
  const [showStructural, setShowStructural] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [showWalkthrough, setShowWalkthrough] = useState(false);
  const viewportRef = useRef(null);
  // Side-by-side 2D/3D only works once there's room for both — below that,
  // stack them instead so neither gets squeezed into an unusable sliver
  // (the 2D canvas has a fixed pixel size, so splitting a phone-width
  // screen in half left it nearly invisible before this).
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 900 : false));
  useEffect(() => {
    function onResize() { setIsNarrow(window.innerWidth < 900); }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 2D/3D split was a fixed 50/50 — fine as a default, but a plan-heavy
  // session wants more room for the 2D canvas while a materials/lighting
  // pass wants more room for the 3D viewport, and there was no way to ask
  // for either. panesRef measures the row (or, stacked on narrow, column)
  // the two panes share; splitRatio is the 2D pane's share of it (0.2-0.8,
  // same clamp both orientations) and the divider below drags it via
  // pointer capture rather than separate mouse/touch listeners, so it
  // tracks correctly through a touch-drag too.
  const panesRef = useRef(null);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  function handleSplitPointerDown(e) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingSplit(true);
  }
  function handleSplitPointerMove(e) {
    if (!draggingSplit || !panesRef.current) return;
    const rect = panesRef.current.getBoundingClientRect();
    const ratio = isNarrow
      ? (e.clientY - rect.top) / rect.height
      : (e.clientX - rect.left) / rect.width;
    setSplitRatio(Math.min(0.8, Math.max(0.2, ratio)));
  }
  function handleSplitPointerUp() {
    setDraggingSplit(false);
  }

  // Cmd/Ctrl+Z to undo, Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y) to redo — ignored
  // while typing in a text field/select so it doesn't fight the browser's
  // own undo inside the room-name input, etc.
  useEffect(() => {
    function onKeyDown(e) {
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod || e.key.toLowerCase() !== 'z' && e.key.toLowerCase() !== 'y') return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
        e.preventDefault();
        actions.redo();
      } else if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        actions.undo();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions]);

  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) || null;
  const selectedStair = stairs.find((s) => s.id === selectedStairId) || null;
  const selectedColumn = columns.find((c) => c.id === selectedColumnId) || null;
  const selectedWall = walls.find((w) => w.id === selectedWallId) || null;
  // Toolbar needs the full opening (kind, width, position) to show its
  // size-preset/width picker, not just the lightweight {roomId|wallId,
  // openingId} selection PlanEditor2D uses for highlighting — resolved here
  // each render from current rooms/walls rather than stored in selection
  // state, so it never goes stale after an edit.
  const selectedOpeningFull = selectedOpening
    ? (() => {
        if (selectedOpening.wallId) {
          const wall = walls.find((w) => w.id === selectedOpening.wallId);
          const o = (wall?.openings || []).find((op) => op.id === selectedOpening.openingId);
          return o ? { ...o, wallId: selectedOpening.wallId } : null;
        }
        const room = rooms.find((r) => r.id === selectedOpening.roomId);
        const o = (room?.openings || []).find((op) => op.id === selectedOpening.openingId);
        return o ? { ...o, roomId: selectedOpening.roomId } : null;
      })()
    : null;

  // The floor switcher always shows at least one floor, plus whatever a room
  // or stair already references (covers a project saved before this feature
  // existed, which has no explicit floor_count) and the active building's
  // own floor_count (covers "+ Floor" on an otherwise-empty new floor, which
  // has no room or stair yet to imply its existence). Floors are scoped to
  // the active building only — each building in a site can have a
  // different number of floors (e.g. a single-story garage next to a
  // 3-story main house).
  const maxDataFloor = Math.max(0, ...buildingRooms.map((r) => r.floor ?? 0), ...buildingStairs.map((s) => (s.floor ?? 0) + 1), ...buildingColumns.map((c) => c.floor ?? 0), ...buildingWalls.map((w) => w.floor ?? 0));
  const floorCount = Math.max(activeBuildingObj.floor_count || 1, maxDataFloor + 1);

  function handleAddFloor() {
    const next = floorCount + 1;
    actions.setMeta({ buildings: buildings.map((b) => (b.id === activeBuilding ? { ...b, floor_count: next } : b)) });
    setActiveFloor(floorCount);
  }

  async function handleSave() {
    setSaving(true);
    setSaveMsg('');
    // Re-captures a fresh thumbnail on every save (not just once) so the
    // project list always shows the latest state of the design, not a
    // stale first-save snapshot. Falls back to whatever thumbnail the
    // project already had if the viewport isn't ready to capture (e.g.
    // a save triggered before the 3D canvas has rendered a frame yet) —
    // never blocks the save itself on this.
    let thumbnail = project.thumbnail;
    const captured = viewportRef.current && viewportRef.current.captureImage();
    if (captured) {
      try {
        thumbnail = await resizeDataUrl(captured, THUMBNAIL_W, THUMBNAIL_H);
      } catch (e) {
        // keep the previous thumbnail (if any) rather than fail the save
      }
    }
    const result = await onSave(projectId, { project: { ...project, thumbnail }, rooms, stairs, columns, walls });
    setSaving(false);
    if (result.ok) savedSnapshotRef.current = { project, rooms, stairs, columns, walls };
    setSaveMsg(result.ok ? t('Saved') : (result.error || t('Save failed')));
    setTimeout(() => setSaveMsg(''), 2500);
    return result;
  }

  // `<a download>` off a blob: URL is silently ignored inside the iOS
  // Capacitor WebView (same root cause as the photoreal-image download bug
  // fixed in PhotoRealModal.jsx) — it just opens/does nothing instead of
  // saving. Sharing the file via navigator.share() triggers the native
  // "Save to Files"/share sheet there; elsewhere the blob <a download>
  // click still works as before.
  function saveOrShareBlob(blob, filename) {
    const file = new File([blob], filename, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file] }).catch(() => {});
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Exports are scoped to the active building only (same reasoning as the
  // 2D editor): an engineer pulls drawings per building, same as any other
  // CAD tool, and these local (non-site-shifted) coordinates would overlap
  // meaninglessly if multiple buildings' rooms were combined into one
  // drawing. The combined, site-shifted view of every building together
  // lives only in the 3D viewport (see worldRooms/worldWalls/etc. above).
  function handleExportPdf() {
    const floorRooms = buildingRooms.filter((r) => (r.floor ?? 0) === activeFloor);
    const dataUrl = exportPlanImage(floorRooms, 20, 16, {
      projectName: project.name,
      floorLabel: floorLabel(activeFloor, t),
      standard,
      t
    });
    const [, base64] = dataUrl.split(',');
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/png' });
    saveOrShareBlob(blob, (project.name || 'floor-plan') + '-' + floorLabel(activeFloor, t) + '.png');
  }

  function handleExportDxf() {
    const floorsMeta = Array.from({ length: floorCount }, (_, floorNum) => ({
      floorNum,
      label: floorLabel(floorNum, t),
      rooms: buildingRooms.filter((r) => (r.floor ?? 0) === floorNum)
    })).filter((f) => f.rooms.length > 0 || buildingWalls.some((w) => (w.floor ?? 0) === f.floorNum));
    if (!floorsMeta.length) return;
    const dxfText = exportFloorsToDxf(project, buildingRooms, floorsMeta, buildingStairs, buildingColumns, buildingWalls, project.wall_height, true, standard, t);
    const blob = new Blob([dxfText], { type: 'application/dxf' });
    saveOrShareBlob(blob, (project.name || 'floor-plan') + '.dxf');
  }

  function handleExportIfc() {
    if (!buildingRooms.length && !buildingWalls.length) return;
    const ifcText = exportProjectToIfc(project, buildingRooms, buildingStairs, buildingColumns, buildingWalls, t);
    const blob = new Blob([ifcText], { type: 'application/x-step' });
    saveOrShareBlob(blob, (project.name || 'floor-plan') + '.ifc');
  }

  // Forcing a fixed camera angle (e.g. dollhouse/top-down) here read as an
  // aerial/drone shot once the AI preserved that exact framing — the user
  // wants control of how close/far the shot is, same as they already
  // control it with the orbit controls and the Dollhouse view checkbox.
  // This just captures whatever angle they're currently looking at.
  function handleOpenPhotoReal() {
    if (!rooms.length && !walls.length) {
      alert(t('You must create a design first'));
      return;
    }
    setShowPhotoReal(true);
  }

  function handleOpenWalkthrough() {
    if (!rooms.length && !walls.length) {
      alert(t('You must create a design first'));
      return;
    }
    setShowWalkthrough(true);
  }

  // Called by VersionHistoryModal with the index the user confirmed. Only
  // reloads the live canvas on success (actions.setProject — the one
  // place with access to the project reducer, which is why this lives
  // here rather than going through client.js directly from the modal
  // like onInvite/onRemoveCollaborator do for collaborator metadata) —
  // the restored version doesn't touch ownerEmail/isOwner/collaborators,
  // so there's nothing for App.jsx to update.
  async function handleRestoreVersion(versionIndex) {
    const result = await restoreProjectVersion(projectId, versionIndex, isOwner ? undefined : ownerEmail);
    if (!result.ok) return { ok: false, error: (result.data && result.data.error) || t('Failed to restore this version') };
    actions.setProject(result.data.project);
    setSaveMsg(t('Version restored'));
    return { ok: true };
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', fontFamily: 'sans-serif', overflowX: 'hidden' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', rowGap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #e5e7eb', boxShadow: '0 1px 3px rgba(17,24,39,0.04)', background: '#fff', zIndex: 1 }}>
        <button type="button" onClick={handleBackClick} style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#374151', padding: '4px 2px' }}>
          <IconBack /> {t('Projects')}
        </button>
        <input
          value={project.name}
          onChange={(e) => actions.setMeta({ name: e.target.value })}
          style={{ fontWeight: 800, fontSize: 17, color: '#1b1e22', border: '1px solid transparent', borderRadius: 6, padding: '3px 10px', textAlign: 'center', flex: '1 1 140px', minWidth: 0 }}
        />
        {/* flexBasis:100% forces this onto its own full-width row below the
            back-button/name-input row — without it, WebKit sizes a flex
            item that is itself a flex-wrap container by its *unwrapped*
            content width, so it never actually shrinks enough to let its
            own buttons wrap, and the overflow gets clipped by the page's
            overflowX:hidden instead of showing on a new line.
            On narrow screens this row doesn't wrap at all — it scrolls
            horizontally instead, so these controls cost one fixed-height
            row no matter how many of them there are, leaving the 2D/3D
            canvas (the actual point of the page) the rest of the viewport
            instead of being pushed below the fold under 4-5 wrapped rows. */}
        <div
          style={
            isNarrow
              ? { display: 'flex', flexWrap: 'nowrap', gap: 8, alignItems: 'center', flexBasis: '100%', minWidth: 0, overflowX: 'auto', WebkitOverflowScrolling: 'touch', paddingBottom: 2 }
              : { display: 'flex', flexWrap: 'wrap', rowGap: 8, gap: 8, alignItems: 'center', justifyContent: 'flex-end', flexBasis: '100%', minWidth: 0 }
          }
        >
          {!isOwner && (
            <span style={{ fontSize: 12, color: '#6b7280', whiteSpace: 'nowrap' }}>
              {t('Shared by {email}').replace('{email}', ownerEmail || '')}
              {lastEditedBy ? ` · ${t('Last edited by {email}').replace('{email}', lastEditedBy)}` : ''}
            </span>
          )}
          <span style={{ fontSize: 12, color: '#6b7280', whiteSpace: 'nowrap' }}>{saveMsg}</span>

          <ActionButton
            compact
            icon={IconSettings}
            onClick={() => setShowSettingsPanel((v) => !v)}
            title={t('Project Settings')}
          >
            {t('Project Settings')}
          </ActionButton>

          <div style={groupDividerStyle} />

          {/* Each of these used to be its own button group (3-4 buttons
              each, separated by a divider) sitting directly in the header
              row — collapsed into one dropdown trigger per group (see
              HeaderMenu's own comment above) now that the row also has to
              make room for the Settings toggle. Every action below is
              unchanged, just reached through one extra click. */}
          <HeaderMenu
            icon={IconDownload}
            label={t('Export')}
            items={[
              { icon: IconDownload, label: t('Export plan'), onClick: handleExportPdf },
              { icon: IconFileCode, label: t('Export DXF'), onClick: handleExportDxf },
              { icon: IconBox, label: t('Export IFC'), onClick: handleExportIfc },
            ]}
          />

          <HeaderMenu
            icon={IconShieldCheck}
            label={t('Reports')}
            items={[
              { icon: IconClipboardList, label: t('Door & Window Schedule'), onClick: () => setShowSchedule(true) },
              { icon: IconShieldCheck, label: t('Design Check'), onClick: () => setShowClashReport(true) },
              { icon: IconCalculator, label: t('Structural Estimate'), onClick: () => setShowStructural(true) },
            ]}
          />

          <HeaderMenu
            icon={IconSparkles}
            label={t('AI Tools')}
            items={[
              { icon: IconSparkles, label: t('Generate realistic image'), title: t('Optional — uses 1 credit from your weekly/monthly plan'), onClick: handleOpenPhotoReal },
              { icon: IconVideo, label: t('Video Walkthrough'), onClick: handleOpenWalkthrough },
              { icon: IconHistory, label: t('Version History'), onClick: () => setShowVersionHistory(true) },
            ]}
          />

          <div style={groupDividerStyle} />

          {isOwner && (
            <ActionButton icon={IconShare} onClick={() => setShowShare(true)}>
              {t('Share')}{collaborators.length > 0 ? ` (${collaborators.length})` : ''}
            </ActionButton>
          )}

          <div style={groupDividerStyle} />

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 8, border: 'none', background: '#c9a96e', color: '#1b1e22', fontWeight: 800, fontSize: 13, cursor: 'pointer', opacity: saving ? 0.6 : 1, whiteSpace: 'nowrap', flex: '0 0 auto' }}
          >
            <IconSave /> {saving ? t('Saving…') : t('Save')}
          </button>
        </div>
      </div>

      <Toolbar
        t={t}
        isNarrow={isNarrow}
        standard={standard}
        mode={mode}
        onModeChange={setMode}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={actions.undo}
        onRedo={actions.redo}
        selectedRoom={selectedRoom}
        onRenameRoom={(id, name) => actions.updateRoom(id, { name })}
        onChangeRoomType={(id, roomTypeId) => {
          const room = rooms.find((r) => r.id === id);
          if (!room) return;
          const roomType = getRoomType(roomTypeId, standard);
          // Naming the room by its type is the common case — free text is
          // still editable right after via the name field for a custom
          // name like "Master Bedroom". Dimensions are only ever bumped
          // UP to the new type's code/practical minimum, never shrunk, so
          // switching type never destroys a larger room the user already
          // drew.
          const patch = { room_type: roomTypeId, name: t(roomType.label) };
          if (!room.points) {
            patch.gw = Math.max(room.gw, roomType.minW);
            patch.gh = Math.max(room.gh, roomType.minH);
          }
          // A balcony is just a room with guard-height walls and no roof
          // slab — build3d.js already renders both per-room via
          // wall_height/has_roof, so no 3D code is needed for the open,
          // railing-height look. Switching away from 'balcony' restores
          // the normal full-height, roofed room (undefined wall_height
          // falls back to the project default — see build3d.js).
          if (roomTypeId === 'balcony') {
            patch.has_roof = false;
            patch.wall_height = BALCONY_WALL_HEIGHT;
          } else if (room.room_type === 'balcony') {
            patch.has_roof = true;
            patch.wall_height = undefined;
          }
          actions.updateRoom(id, patch);
        }}
        onResizeRoomInputs={(id, gw, gh) => actions.updateRoom(id, { gw, gh })}
        onChangeRoomMaterial={(id, field, value) => actions.updateRoom(id, { [field]: value })}
        onDeleteRoom={(id) => { actions.removeRoom(id); setSelectedRoomId(null); }}
        selectedOpening={selectedOpeningFull}
        onChangeOpeningWidth={(sel, width) => {
          if (sel.wallId) actions.updateWallOpening(sel.wallId, sel.openingId, { width });
          else actions.updateOpening(sel.roomId, sel.openingId, { width });
        }}
        onDeleteOpening={(sel) => {
          if (sel.wallId) actions.removeWallOpening(sel.wallId, sel.openingId);
          else actions.removeOpening(sel.roomId, sel.openingId);
          setSelectedOpening(null);
        }}
        floorCount={floorCount}
        activeFloor={activeFloor}
        onSetActiveFloor={setActiveFloor}
        onAddFloor={handleAddFloor}
        buildings={buildings}
        activeBuilding={activeBuilding}
        onSetActiveBuilding={(id) => { setActiveBuilding(id); setActiveFloor(0); }}
        onAddBuilding={handleAddBuilding}
        onRenameBuilding={handleRenameBuilding}
        onMoveBuildingSite={handleMoveBuildingSite}
        selectedStair={selectedStair}
        onResizeStairWidth={(id, width) => actions.updateStair(id, { width })}
        onDeleteStair={(id) => { actions.removeStair(id); setSelectedStairId(null); }}
        selectedColumn={selectedColumn}
        onDeleteColumn={(id) => { actions.removeColumn(id); setSelectedColumnId(null); }}
        selectedWall={selectedWall}
        onDeleteWall={(id) => { actions.removeWall(id); setSelectedWallId(null); }}
      />

      <div style={{ display: 'flex', flexDirection: isNarrow ? 'column' : 'row', flex: 1, minHeight: 0 }}>
        {showSettingsPanel && (
          <div
            style={
              isNarrow
                ? { flex: '0 0 auto', maxHeight: '40%', overflow: 'auto', borderBottom: '1px solid #e5e7eb', background: '#fafafa', padding: '12px 14px' }
                : { flex: '0 0 220px', overflow: 'auto', borderInlineEnd: '1px solid #e5e7eb', background: '#fafafa', padding: '14px 16px' }
            }
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <h3 style={{ fontSize: 13, fontWeight: 800, color: '#1b1e22', margin: 0 }}>{t('Project Settings')}</h3>
              <button
                type="button"
                onClick={() => setShowSettingsPanel(false)}
                aria-label={t('Close')}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 16, lineHeight: 1, padding: 2 }}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#6b7280', marginBottom: 6 }}>{t('View')}</div>
                <label style={{ fontSize: 12.5, color: '#374151', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <IconEye /> <input type="checkbox" checked={dollhouse} onChange={(e) => setDollhouse(e.target.checked)} /> {t('Dollhouse view')}
                </label>
                <label style={{ fontSize: 12.5, color: '#374151', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <IconCamera /> <input type="checkbox" checked={renderView} onChange={(e) => setRenderView(e.target.checked)} /> {t('Render view')}
                </label>
                <label style={{ fontSize: 12.5, color: '#374151', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconLayers /> <input type="checkbox" checked={showFoundation} onChange={(e) => setShowFoundation(e.target.checked)} /> {t('Show Foundation')}
                </label>
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#6b7280', marginBottom: 6 }}>{t('Code Standard')}</div>
                <select
                  value={standard}
                  onChange={(e) => actions.setMeta({ code_standard: e.target.value })}
                  style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12.5 }}
                >
                  <option value="irc">{t('IRC (US)')}</option>
                  <option value="eu">{t('EU (DIN/EN)')}</option>
                  <option value="uae">{t('UAE (DBC)')}</option>
                </select>
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#6b7280', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <IconPalette /> {t('Wall Material')}
                </div>
                <select
                  value={project.wall_material}
                  onChange={(e) => actions.setMeta({ wall_material: e.target.value })}
                  style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12.5, marginBottom: 6 }}
                >
                  {Object.entries(MATERIALS).map(([key, m]) => (
                    <option key={key} value={key}>{t(m.label)}</option>
                  ))}
                </select>
                <label style={{ fontSize: 12.5, color: '#374151', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {t('Wall color')}
                  <input
                    type="color"
                    value={project.wall_color}
                    onChange={(e) => actions.setMeta({ wall_color: e.target.value })}
                    style={{ width: 32, height: 26, padding: 0, border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer' }}
                  />
                </label>
              </div>
            </div>
          </div>
        )}
        <div
          ref={panesRef}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          style={{ display: 'flex', flexDirection: isNarrow ? 'column' : 'row', flex: 1, minHeight: 0, minWidth: 0 }}
        >
        <div style={isNarrow ? { flex: `0 0 ${splitRatio * 100}%`, overflow: 'auto', minHeight: 0 } : { flex: `0 0 ${splitRatio * 100}%`, overflow: 'auto', minWidth: 0 }}>
          <PlanEditor2D
            rooms={buildingRooms}
            stairs={buildingStairs}
            columns={buildingColumns}
            walls={buildingWalls}
            showFoundation={showFoundation}
            standard={standard}
            wallHeight={project.wall_height}
            mode={mode}
            activeFloor={activeFloor}
            selectedRoomId={selectedRoomId}
            selectedOpening={selectedOpening}
            selectedStairId={selectedStairId}
            selectedColumnId={selectedColumnId}
            selectedWallId={selectedWallId}
            onAddRoom={(rect) => {
              // Drawing a room used to leave the tool in "Add Room" mode
              // with nothing selected, so the naming/sizing panel (which
              // only shows for a selected room, in Select mode) never
              // appeared until the user manually switched tools and
              // tapped the room again — looking like those options had
              // simply gone missing. Auto-selecting the room just drawn
              // and switching back to Select fixes that.
              const room = actions.addRectRoom({ ...rect, building: activeBuilding });
              setSelectedRoomId(room.id);
              setMode('select');
            }}
            onAddPolygonRoom={(points) => {
              const room = actions.addPolygonRoom({ points, floor: activeFloor, building: activeBuilding });
              setSelectedRoomId(room.id);
              setMode('select');
            }}
            onMoveRoom={(id, gx, gy) => actions.updateRoom(id, { gx, gy })}
            onResizeRoom={(id, gw, gh) => actions.updateRoom(id, { gw, gh })}
            onMovePolygonRoom={(id, points) => {
              const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
              const gx = Math.min(...xs), gy = Math.min(...ys);
              const gw = Math.max(...xs) - gx, gh = Math.max(...ys) - gy;
              actions.updateRoom(id, { points, gx, gy, gw, gh });
            }}
            onSelectRoom={setSelectedRoomId}
            onAddOpening={actions.addOpening}
            onSelectOpening={setSelectedOpening}
            onAddStair={(opts) => actions.addStair(createStair({ ...opts, building: activeBuilding }))}
            onMoveStair={(id, x, y, rotation) => actions.moveStair(id, x, y, rotation)}
            onSelectStair={setSelectedStairId}
            onAddColumn={(opts) => actions.addColumn(createColumn({ ...opts, building: activeBuilding }))}
            onMoveColumn={(id, x, y) => actions.moveColumn(id, x, y)}
            onSelectColumn={setSelectedColumnId}
            onAddWall={(opts) => {
              const wall = createWall({ ...opts, building: activeBuilding });
              actions.addWall(wall);
              setSelectedWallId(wall.id);
              setMode('select');
            }}
            onMoveWall={(id, x1, y1, x2, y2) => actions.moveWall(id, x1, y1, x2, y2)}
            onSelectWall={setSelectedWallId}
            onAddWallOpening={actions.addWallOpening}
          />
        </div>

        {/* Drag to resize the 2D/3D split — onPointerMove/Up live on
            panesRef above (not this handle) so a fast drag that outruns
            the pointer isn't lost the moment it leaves this thin strip;
            setPointerCapture on pointerdown below is what keeps delivering
            those events to it/its ancestor regardless of what's under the
            cursor. touch-action: none stops mobile Safari/Chrome from
            also trying to scroll the page while dragging. */}
        <div
          onPointerDown={handleSplitPointerDown}
          title={t('Drag to resize')}
          style={
            isNarrow
              ? { flex: '0 0 auto', height: 8, cursor: 'row-resize', touchAction: 'none', background: draggingSplit ? '#c9a96e' : '#e5e7eb' }
              : { flex: '0 0 auto', width: 8, cursor: 'col-resize', touchAction: 'none', background: draggingSplit ? '#c9a96e' : '#e5e7eb' }
          }
        />

        <div style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
          <Viewport3D
            ref={viewportRef}
            rooms={worldRooms}
            stairs={worldStairs}
            columns={worldColumns}
            walls={worldWalls}
            wallHeight={project.wall_height}
            wallColor={project.wall_color}
            wallMaterial={project.wall_material}
            t={t}
            dollhouse={dollhouse}
            floorGap={dollhouse ? 1.2 : 0}
            renderView={renderView}
            showFoundation={showFoundation}
          />
        </div>
        </div>
      </div>

      <Suspense fallback={null}>
        {showPhotoReal && (
          <PhotoRealModal
            captureImage={() => viewportRef.current && viewportRef.current.captureImage()}
            onClose={() => setShowPhotoReal(false)}
            t={t}
          />
        )}

        {showSchedule && (
          <OpeningsScheduleModal
            rooms={buildingRooms}
            walls={buildingWalls}
            wallHeight={project.wall_height}
            onClose={() => setShowSchedule(false)}
            t={t}
          />
        )}

        {showClashReport && (
          <ClashReportModal
            rooms={buildingRooms}
            walls={buildingWalls}
            columns={buildingColumns}
            stairs={buildingStairs}
            wallHeight={project.wall_height}
            standard={standard}
            onClose={() => setShowClashReport(false)}
            t={t}
          />
        )}

        {showStructural && (
          <StructuralReportModal
            rooms={buildingRooms}
            walls={buildingWalls}
            wallHeight={project.wall_height}
            onClose={() => setShowStructural(false)}
            t={t}
          />
        )}

        {showShare && (
          <ShareModal
            projectId={projectId}
            collaborators={collaborators}
            onInvite={onInvite}
            onRemove={onRemoveCollaborator}
            onClose={() => setShowShare(false)}
            t={t}
          />
        )}

        {showVersionHistory && (
          <VersionHistoryModal
            projectId={projectId}
            ownerEmail={isOwner ? undefined : ownerEmail}
            onRestore={handleRestoreVersion}
            onClose={() => setShowVersionHistory(false)}
            t={t}
          />
        )}

        {showWalkthrough && (
          <VideoWalkthroughModal
            onStart={(opts) => viewportRef.current.startWalkthroughRecording(opts)}
            onCancel={() => viewportRef.current && viewportRef.current.cancelWalkthroughRecording()}
            onClose={() => setShowWalkthrough(false)}
            saveOrShareBlob={saveOrShareBlob}
            filenameBase={(project.name || 'floor-plan') + '-walkthrough'}
            t={t}
          />
        )}
      </Suspense>
    </div>
  );
}
