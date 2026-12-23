// Small inline SVG icon set for the Engineers editor's header/toolbar —
// deliberately not a dependency (no icon library in this project), just
// plain 18x18 stroke icons in the lucide/feather style so they inherit
// `color` from their button and never need a build-time asset pipeline.
// Each is a tiny, static functional component; add more here as needed
// rather than reaching for a new package.

const base = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round'
};

function Svg({ children, style }) {
  return <svg {...base} style={style} aria-hidden="true">{children}</svg>;
}

export function IconBack(props) {
  return <Svg {...props}><path d="M19 12H5M12 19l-7-7 7-7" /></Svg>;
}
export function IconEye(props) {
  return <Svg {...props}><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" /><circle cx="12" cy="12" r="3" /></Svg>;
}
export function IconCamera(props) {
  return (
    <Svg {...props}>
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2Z" />
      <circle cx="12" cy="13" r="4" />
    </Svg>
  );
}
export function IconLayers(props) {
  return (
    <Svg {...props}>
      <path d="m12 2 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </Svg>
  );
}
export function IconPalette(props) {
  return (
    <Svg {...props}>
      <path d="M12 2a10 10 0 1 0 0 20c1.5 0 2-1 2-2s-.3-1.3-.3-2 .6-1.5 1.8-1.5H17a4 4 0 0 0 4-4c0-5-4-10.5-9-10.5Z" />
      <circle cx="6.5" cy="11.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="9.5" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="11.5" r="1.3" fill="currentColor" stroke="none" />
    </Svg>
  );
}
export function IconDownload(props) {
  return (
    <Svg {...props}>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 20h16" />
    </Svg>
  );
}
export function IconFileCode(props) {
  return (
    <Svg {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="m10 13-2 2 2 2" />
      <path d="m14 13 2 2-2 2" />
    </Svg>
  );
}
export function IconBox(props) {
  return (
    <Svg {...props}>
      <path d="m21 8-9-5-9 5 9 5 9-5Z" />
      <path d="M3 8v8l9 5 9-5V8" />
      <path d="M12 13v8" />
    </Svg>
  );
}
export function IconClipboardList(props) {
  return (
    <Svg {...props}>
      <rect x="6" y="3" width="12" height="4" rx="1" />
      <path d="M8 3v0a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v0" />
      <path d="M8 3H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-2" />
      <path d="M9 12h6M9 16h6M9 8h2" />
    </Svg>
  );
}
export function IconShieldCheck(props) {
  return (
    <Svg {...props}>
      <path d="M12 2 4 5v6c0 5 3.4 9 8 11 4.6-2 8-6 8-11V5Z" />
      <path d="m9 12 2 2 4-4" />
    </Svg>
  );
}
export function IconCalculator(props) {
  return (
    <Svg {...props}>
      <rect x="4" y="2" width="16" height="20" rx="2" />
      <path d="M8 6h8" />
      <path d="M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h.01M16 19h.01" strokeWidth="2.4" />
    </Svg>
  );
}
export function IconSparkles(props) {
  return (
    <Svg {...props}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
      <path d="m7 7 2 2M15 15l2 2M17 7l-2 2M9 15l-2 2" />
      <circle cx="12" cy="12" r="2.2" />
    </Svg>
  );
}
export function IconVideo(props) {
  return (
    <Svg {...props}>
      <rect x="2" y="5" width="14" height="14" rx="2" />
      <path d="m22 8-6 4 6 4Z" />
    </Svg>
  );
}
export function IconShare(props) {
  return (
    <Svg {...props}>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="m8.6 10.5 6.8-4M8.6 13.5l6.8 4" />
    </Svg>
  );
}
export function IconHistory(props) {
  return (
    <Svg {...props}>
      <path d="M3 12a9 9 0 1 0 2.6-6.3" />
      <path d="M3 5v5h5" />
      <path d="M12 7v5l3 3" />
    </Svg>
  );
}
export function IconSave(props) {
  return (
    <Svg {...props}>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
      <path d="M17 21v-8H7v8" />
      <path d="M7 3v5h8" />
    </Svg>
  );
}
export function IconCursor(props) {
  return <Svg {...props}><path d="m4 3 7 18 2.5-7.5L21 11 4 3Z" /></Svg>;
}
export function IconSquarePlus(props) {
  return (
    <Svg {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M12 8v8M8 12h8" />
    </Svg>
  );
}
export function IconPolygon(props) {
  return <Svg {...props}><path d="M9 3 3 9v6l6 6h6l6-6V9l-6-6Z" /></Svg>;
}
export function IconCircle(props) {
  return <Svg {...props}><circle cx="12" cy="12" r="9" /></Svg>;
}
export function IconWall(props) {
  return (
    <Svg {...props}>
      <path d="M3 6h18M3 11h18M3 16h18" />
      <path d="M8 6v5M16 6v5M4 11v5M12 11v5M20 11v5" />
    </Svg>
  );
}
export function IconDoor(props) {
  return (
    <Svg {...props}>
      <path d="M5 21V4a1 1 0 0 1 1-1h8l5 3v15Z" />
      <path d="M5 21h14" />
      <circle cx="14.5" cy="12" r="0.8" fill="currentColor" stroke="none" />
    </Svg>
  );
}
export function IconWindow(props) {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="16" height="16" rx="1" />
      <path d="M12 4v16M4 12h16" />
    </Svg>
  );
}
export function IconStairs(props) {
  return (
    <Svg {...props}>
      <path d="M4 20v-4h4v-4h4v-4h4V4h4" />
    </Svg>
  );
}
export function IconColumn(props) {
  return (
    <Svg {...props}>
      <path d="M5 3h14M5 21h14" />
      <path d="M8 3v18M16 3v18" />
    </Svg>
  );
}
export function IconUndo(props) {
  return <Svg {...props}><path d="M3 10h10a5 5 0 0 1 0 10H9" /><path d="m3 10 5-5M3 10l5 5" /></Svg>;
}
export function IconRedo(props) {
  return <Svg {...props}><path d="M21 10H11a5 5 0 0 0 0 10h4" /><path d="m21 10-5-5M21 10l-5 5" /></Svg>;
}
export function IconPlus(props) {
  return <Svg {...props}><path d="M12 5v14M5 12h14" /></Svg>;
}
export function IconFolder(props) {
  return <Svg {...props}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></Svg>;
}
export function IconEdit(props) {
  return (
    <Svg {...props}>
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z" />
    </Svg>
  );
}
export function IconChevronDown(props) {
  return <Svg {...props}><path d="m6 9 6 6 6-6" /></Svg>;
}
export function IconSettings(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </Svg>
  );
}
