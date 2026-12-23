import { useEffect, useRef, useState } from 'react';
import { FLOOR_CAP, BUILDING_CAP, floorLabel } from '../lib/planGeometry.js';
import { ROOM_TYPES, getRoomType } from '../lib/roomTypes.js';
import { STAIR_WIDTH, stairMinWidth, stairMinWidthCodeRef, resolveOpeningWidth } from '../lib/build3d.js';
import { MATERIALS } from '../lib/materials.js';
import { presetsForKind, presetIdForWidth } from '../lib/openingTypes.js';
import {
  IconCursor, IconSquarePlus, IconPolygon, IconCircle, IconWall, IconDoor, IconWindow, IconStairs, IconColumn,
  IconUndo, IconRedo, IconEdit
} from './icons.jsx';

// A plain `value={someNumber}` controlled input fights the user the
// moment they clear it to type a new number: an empty field parses to
// NaN, the old onChange fell back to the previous value, and React
// immediately re-renders the input back to showing that old value —
// so backspacing visibly did nothing ("the number won't clear/won't
// change"). This keeps its own local text so the field can sit empty
// (or mid-edit, e.g. "6.") while the user types, only pushing a
// clamped number upstream once it actually parses, and only
// re-syncing its text from the outside (switching to a different
// room/stair, or an external change like a room-type bump) rather
// than after every keystroke of its own.
function DimensionField({ entityId, value, min, step = 0.1, onCommit, style }) {
  const [text, setText] = useState(() => String(value));
  const pushedRef = useRef(value);
  const entityRef = useRef(entityId);

  useEffect(() => {
    const entityChanged = entityId !== entityRef.current;
    const externallyChanged = value !== pushedRef.current;
    if (entityChanged || externallyChanged) {
      setText(String(value));
      pushedRef.current = value;
      entityRef.current = entityId;
    }
  }, [entityId, value]);

  function handleChange(e) {
    const raw = e.target.value;
    setText(raw);
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) return; // mid-edit (empty, "-", "6.") — wait for more input
    const clamped = Math.max(parsed, min);
    pushedRef.current = clamped;
    if (clamped !== value) onCommit(clamped);
  }

  function handleBlur() {
    const parsed = parseFloat(text);
    const resolved = Number.isFinite(parsed) ? Math.max(parsed, min) : value;
    setText(String(resolved));
    pushedRef.current = resolved;
    if (resolved !== value) onCommit(resolved);
  }

  return (
    <input
      type="number"
      step={step}
      min={min}
      value={text}
      onChange={handleChange}
      onBlur={handleBlur}
      style={style}
    />
  );
}

const TOOLS = [
  { id: 'select', label: 'Select', icon: IconCursor },
  { id: 'room', label: 'Add Room', icon: IconSquarePlus },
  { id: 'polygon', label: 'Add Polygon Room', icon: IconPolygon },
  { id: 'circle', label: 'Add Circle Room', icon: IconCircle },
  { id: 'wall', label: 'Add Wall', icon: IconWall },
  { id: 'door', label: 'Add Door', icon: IconDoor },
  { id: 'window', label: 'Add Window', icon: IconWindow },
  { id: 'stairs', label: 'Add Stairs', icon: IconStairs },
  { id: 'column', label: 'Add Column', icon: IconColumn }
];

const btnStyle = (active) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '8px 14px',
  borderRadius: 8,
  border: active ? '2px solid #c9a96e' : '1px solid #d1d5db',
  background: active ? '#fdf6ea' : '#fff',
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer'
});

export default function Toolbar({
  t,
  isNarrow = false,
  mode,
  standard = 'irc',
  onModeChange,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  selectedRoom,
  onRenameRoom,
  onChangeRoomType,
  onResizeRoomInputs,
  onChangeRoomMaterial,
  onDeleteRoom,
  selectedOpening,
  onChangeOpeningWidth,
  onDeleteOpening,
  floorCount = 1,
  activeFloor = 0,
  onSetActiveFloor,
  onAddFloor,
  buildings = [],
  activeBuilding,
  onSetActiveBuilding,
  onAddBuilding,
  onRenameBuilding,
  onMoveBuildingSite,
  selectedStair,
  onResizeStairWidth,
  onDeleteStair,
  selectedColumn,
  onDeleteColumn,
  selectedWall,
  onDeleteWall
}) {
  // On narrow screens none of these rows wrap — each one scrolls
  // horizontally on its own instead, so the total toolbar height stays
  // fixed (a handful of single-line rows) no matter how many floors/tools
  // exist or whether an entity is selected, leaving the rest of the
  // viewport for the actual 2D/3D canvas. On wider screens the familiar
  // wrapping layout is unchanged.
  const rowStyle = isNarrow
    ? { display: 'flex', flexWrap: 'nowrap', gap: 6, alignItems: 'center', padding: '8px 14px', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }
    : { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '8px 14px' };
  const itemNoShrink = isNarrow ? { flex: '0 0 auto', whiteSpace: 'nowrap' } : null;
  const activeBuildingObj = buildings.find((b) => b.id === activeBuilding) || buildings[0] || { name: '', x: 0, z: 0 };

  // The building name/Site X/Site Z fields used to sit permanently in this
  // row next to the building tabs — rarely touched (set once when a
  // building is placed, almost never after), but still costing the same
  // row width as the tabs themselves every time, which is most of what
  // made this row need its own horizontal scroll on a narrow screen.
  // Folded behind one edit toggle instead; collapses back to closed on
  // switching buildings so it doesn't silently stay open on whichever
  // building happens to get selected next.
  const [editingBuilding, setEditingBuilding] = useState(false);
  useEffect(() => { setEditingBuilding(false); }, [activeBuilding]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', borderBottom: '1px solid #e5e7eb' }}>
      {buildings.length > 0 && (
        <div style={{ ...rowStyle, borderBottom: '1px solid #f3f4f6' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#6b7280', ...itemNoShrink }}>{t('Buildings')}:</span>
          {buildings.map((b) => (
            <button
              key={b.id}
              type="button"
              style={{ ...btnStyle(b.id === activeBuilding), ...itemNoShrink }}
              onClick={() => onSetActiveBuilding && onSetActiveBuilding(b.id)}
              title={b.name}
            >
              {b.name}
            </button>
          ))}
          {buildings.length < BUILDING_CAP && (
            <button type="button" style={{ ...btnStyle(false), ...itemNoShrink }} onClick={() => onAddBuilding && onAddBuilding()}>
              + {t('Add Building')}
            </button>
          )}
          <span style={{ width: 1, alignSelf: 'stretch', background: '#e5e7eb', margin: '0 4px', flex: '0 0 auto' }} />
          <button
            type="button"
            style={{ ...btnStyle(editingBuilding), ...itemNoShrink, padding: '8px 10px' }}
            onClick={() => setEditingBuilding((v) => !v)}
            title={t('Edit building details')}
            aria-label={t('Edit building details')}
          >
            <IconEdit />
          </button>
          {editingBuilding && (
            <>
              <input
                key={activeBuilding}
                defaultValue={activeBuildingObj.name}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name && name !== activeBuildingObj.name) onRenameBuilding && onRenameBuilding(activeBuilding, name);
                }}
                placeholder={t('Building name')}
                style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12, width: 120, ...itemNoShrink }}
              />
              <label style={{ fontSize: 12, color: '#6b7280', display: 'flex', alignItems: 'center', gap: 4, ...itemNoShrink }}>
                {t('Site X')}
                <DimensionField
                  entityId={activeBuilding}
                  value={activeBuildingObj.x || 0}
                  min={-10000}
                  step={0.5}
                  onCommit={(v) => onMoveBuildingSite && onMoveBuildingSite(activeBuilding, v, activeBuildingObj.z || 0)}
                  style={{ width: 56, padding: '5px 6px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12 }}
                />
                m
              </label>
              <label style={{ fontSize: 12, color: '#6b7280', display: 'flex', alignItems: 'center', gap: 4, ...itemNoShrink }}>
                {t('Site Z')}
                <DimensionField
                  entityId={activeBuilding}
                  value={activeBuildingObj.z || 0}
                  min={-10000}
                  step={0.5}
                  onCommit={(v) => onMoveBuildingSite && onMoveBuildingSite(activeBuilding, activeBuildingObj.x || 0, v)}
                  style={{ width: 56, padding: '5px 6px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12 }}
                />
                m
              </label>
            </>
          )}
        </div>
      )}
      <div style={{ ...rowStyle, borderBottom: '1px solid #f3f4f6' }}>
        <button type="button" style={{ ...btnStyle(false), ...itemNoShrink, opacity: canUndo ? 1 : 0.4 }} disabled={!canUndo} onClick={onUndo} title={t('Undo')}>
          <IconUndo /> {t('Undo')}
        </button>
        <button type="button" style={{ ...btnStyle(false), ...itemNoShrink, opacity: canRedo ? 1 : 0.4 }} disabled={!canRedo} onClick={onRedo} title={t('Redo')}>
          <IconRedo /> {t('Redo')}
        </button>
        <span style={{ width: 1, alignSelf: 'stretch', background: '#e5e7eb', margin: '0 4px', flex: '0 0 auto' }} />
        {Array.from({ length: floorCount }, (_, i) => i).map((f) => (
          <button
            key={f}
            type="button"
            style={{ ...btnStyle(f === activeFloor), ...itemNoShrink }}
            onClick={() => onSetActiveFloor && onSetActiveFloor(f)}
            title={floorLabel(f, t)}
          >
            {floorLabel(f, t)}
          </button>
        ))}
        {floorCount < FLOOR_CAP && (
          <button type="button" style={{ ...btnStyle(false), ...itemNoShrink }} onClick={() => onAddFloor && onAddFloor()}>
            + {t('Add Floor')}
          </button>
        )}
      </div>

      <div style={rowStyle}>
        {TOOLS.map((tool) => (
          <button key={tool.id} type="button" style={{ ...btnStyle(mode === tool.id), ...itemNoShrink }} onClick={() => onModeChange(tool.id)}>
            <tool.icon /> {t(tool.label)}
          </button>
        ))}

        {mode === 'polygon' && (
          <span style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
            {t('Tap to place each corner, then double-tap (or tap the first corner again) to finish')}
          </span>
        )}

        {mode === 'circle' && (
          <span style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
            {t('Drag from the center to set the radius')}
          </span>
        )}
      </div>

      {(selectedRoom || selectedOpening || selectedStair || selectedColumn || selectedWall) && (
        <div style={{ ...rowStyle, borderTop: '1px solid #f3f4f6' }}>
        {selectedRoom && (() => {
          const roomType = getRoomType(selectedRoom.room_type, standard);
          // A free-form room (polygon or circle) has no gw/gh inputs to clamp
          // the way a rectangular room's are (there's no single "resize" that
          // makes sense for an arbitrary hand-drawn shape), so unlike a
          // rectangular room it can't be silently bumped up to the type's
          // minimum in onChangeRoomType — it's flagged instead, against its
          // bounding box (already kept up to date for every free-form room,
          // see createPolygonRoom/onMovePolygonRoom), the same two numbers a
          // rectangular room's own W×H are checked against.
          const belowMin = !!selectedRoom.points && (selectedRoom.gw < roomType.minW || selectedRoom.gh < roomType.minH);
          return (
            <>
              <select
                value={roomType.id}
                onChange={(e) => onChangeRoomType(selectedRoom.id, e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13, ...itemNoShrink }}
              >
                {ROOM_TYPES.map((rt) => (
                  <option key={rt.id} value={rt.id}>{t(rt.label)}</option>
                ))}
              </select>
              <input
                value={selectedRoom.name}
                onChange={(e) => onRenameRoom(selectedRoom.id, e.target.value)}
                style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13, width: 140, ...itemNoShrink }}
              />
              <label style={{ fontSize: 11, color: '#6b7280', ...itemNoShrink }}>
                {t('Wall')}
                <select
                  value={selectedRoom.wall_material || ''}
                  onChange={(e) => onChangeRoomMaterial(selectedRoom.id, 'wall_material', e.target.value || undefined)}
                  style={{ marginInlineStart: 4, padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13 }}
                >
                  <option value="">{t('(default)')}</option>
                  {Object.entries(MATERIALS).map(([key, m]) => (
                    <option key={key} value={key}>{t(m.label)}</option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: 11, color: '#6b7280', ...itemNoShrink }}>
                {t('Floor finish')}
                <select
                  value={selectedRoom.floor_material || ''}
                  onChange={(e) => onChangeRoomMaterial(selectedRoom.id, 'floor_material', e.target.value || undefined)}
                  style={{ marginInlineStart: 4, padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13 }}
                >
                  <option value="">{t('(default)')}</option>
                  {Object.entries(MATERIALS).map(([key, m]) => (
                    <option key={key} value={key}>{t(m.label)}</option>
                  ))}
                </select>
              </label>
              {!selectedRoom.points && (
                <>
                  <label style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
                    {t('W')}
                    <DimensionField
                      entityId={selectedRoom.id}
                      value={selectedRoom.gw}
                      min={roomType.minW}
                      onCommit={(gw) => onResizeRoomInputs(selectedRoom.id, gw, selectedRoom.gh)}
                      style={{ width: 60, marginInlineStart: 4, padding: '4px 6px', borderRadius: 6, border: '1px solid #d1d5db' }}
                    />
                  </label>
                  <label style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
                    {t('H')}
                    <DimensionField
                      entityId={selectedRoom.id}
                      value={selectedRoom.gh}
                      min={roomType.minH}
                      onCommit={(gh) => onResizeRoomInputs(selectedRoom.id, selectedRoom.gw, gh)}
                      style={{ width: 60, marginInlineStart: 4, padding: '4px 6px', borderRadius: 6, border: '1px solid #d1d5db' }}
                    />
                  </label>
                </>
              )}
              <span style={{ fontSize: 11, color: belowMin ? '#b91c1c' : '#9ca3af', fontWeight: belowMin ? 700 : 400, ...itemNoShrink }}>
                {t('Min')} {roomType.minW}×{roomType.minH} m{roomType.codeBased ? ' (' + roomType.codeRef + ')' : ''}
                {belowMin ? ' — ' + t('too small for this room type') : ''}
              </span>
              <button
                type="button"
                style={{ ...btnStyle(false), ...itemNoShrink }}
                onClick={() => { if (window.confirm(t('Delete this? This cannot be undone.'))) onDeleteRoom(selectedRoom.id); }}
              >
                {t('Delete Room')}
              </button>
            </>
          );
        })()}

        {selectedOpening && (() => {
          const presets = presetsForKind(selectedOpening.kind);
          const currentWidth = resolveOpeningWidth(selectedOpening);
          return (
            <>
              <select
                value={presetIdForWidth(selectedOpening.kind, currentWidth)}
                onChange={(e) => {
                  const preset = presets.find((p) => p.id === e.target.value);
                  if (preset) onChangeOpeningWidth(selectedOpening, preset.width);
                }}
                style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13, ...itemNoShrink }}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>{t(p.label)} ({p.width} m)</option>
                ))}
                <option value="custom">{t('Custom width')}</option>
              </select>
              <label style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
                {t('Width')}
                <DimensionField
                  entityId={selectedOpening.openingId}
                  value={currentWidth}
                  min={0.3}
                  onCommit={(width) => onChangeOpeningWidth(selectedOpening, width)}
                  style={{ width: 60, marginInlineStart: 4, padding: '4px 6px', borderRadius: 6, border: '1px solid #d1d5db' }}
                />
              </label>
              <button
                type="button"
                style={{ ...btnStyle(false), ...itemNoShrink }}
                onClick={() => { if (window.confirm(t('Delete this? This cannot be undone.'))) onDeleteOpening(selectedOpening); }}
              >
                {t('Delete Opening')}
              </button>
            </>
          );
        })()}

        {selectedStair && (() => {
          const minWidth = stairMinWidth(standard);
          return (
            <>
              <label style={{ fontSize: 12, color: '#6b7280', ...itemNoShrink }}>
                {t('Width')}
                <DimensionField
                  entityId={selectedStair.id}
                  value={selectedStair.width ?? STAIR_WIDTH}
                  min={minWidth}
                  step={0.05}
                  onCommit={(width) => onResizeStairWidth(selectedStair.id, width)}
                  style={{ width: 60, marginInlineStart: 4, padding: '4px 6px', borderRadius: 6, border: '1px solid #d1d5db' }}
                />
              </label>
              <span style={{ fontSize: 11, color: '#9ca3af', ...itemNoShrink }}>
                {t('Min')} {minWidth} m ({stairMinWidthCodeRef(standard)})
              </span>
              <button
                type="button"
                style={{ ...btnStyle(false), ...itemNoShrink }}
                onClick={() => { if (window.confirm(t('Delete this? This cannot be undone.'))) onDeleteStair(selectedStair.id); }}
              >
                {t('Delete Stairs')}
              </button>
            </>
          );
        })()}

        {selectedColumn && (
          <button
            type="button"
            style={{ ...btnStyle(false), ...itemNoShrink }}
            onClick={() => { if (window.confirm(t('Delete this? This cannot be undone.'))) onDeleteColumn(selectedColumn.id); }}
          >
            {t('Delete Column')}
          </button>
        )}

        {selectedWall && (
          <button
            type="button"
            style={{ ...btnStyle(false), ...itemNoShrink }}
            onClick={() => { if (window.confirm(t('Delete this? This cannot be undone.'))) onDeleteWall(selectedWall.id); }}
          >
            {t('Delete Wall')}
          </button>
        )}
        </div>
      )}
    </div>
  );
}
