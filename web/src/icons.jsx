// Inline stroke icons (no icon font, no emoji).
const I = ({ children, size = 24, fill = 'none', ...p }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}>{children}</svg>
);
const thumb = 'M7 10v11H3V10h4zm0 0 4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7';
export const Search = (p) => <I {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></I>;
export const Back = (p) => <I {...p}><path d="M15 5l-7 7 7 7" /></I>;
export const Right = (p) => <I {...p}><path d="M9 5l7 7-7 7" /></I>;
export const Down = (p) => <I {...p}><path d="M6 9l6 6 6-6" /></I>;
export const Up = (p) => <I {...p}><path d="M6 15l6-6 6 6" /></I>;
export const More = (p) => <I fill="currentColor" stroke="none" {...p}><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></I>;
export const Play = (p) => <I fill="currentColor" stroke="none" {...p}><path d="M7 4v16l13-8z" /></I>;
export const Pause = (p) => <I fill="currentColor" stroke="none" {...p}><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></I>;
export const Next = (p) => <I fill="currentColor" stroke="none" {...p}><path d="M5 5v14l10-7z" /><rect x="16" y="5" width="3" height="14" rx="1" /></I>;
export const Prev = (p) => <I fill="currentColor" stroke="none" {...p}><path d="M19 5v14L9 12z" /><rect x="5" y="5" width="3" height="14" rx="1" /></I>;
export const Like = ({ on, ...p }) => <I fill={on ? 'currentColor' : 'none'} {...p}><path d={thumb} /></I>;
export const Dislike = ({ on, ...p }) => <I fill={on ? 'currentColor' : 'none'} style={{ transform: 'rotate(180deg)' }} {...p}><path d={thumb} /></I>;
export const Shuffle = (p) => <I {...p}><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></I>;
export const Download = (p) => <I {...p}><path d="M12 4v12m0 0-5-5m5 5 5-5M5 20h14" /></I>;
export const Music = (p) => <I {...p}><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.5" fill="currentColor" /><circle cx="17.5" cy="16" r="2.5" fill="currentColor" /></I>;
export const Mic = (p) => <I {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></I>;
export const Queue = (p) => <I {...p}><path d="M4 6h16M4 12h10M4 18h10M18 14v6l4-3z" /></I>;
export const PlusQ = (p) => <I {...p}><path d="M4 6h12M4 12h12M4 18h8M18 15v6M15 18h6" /></I>;
export const User = (p) => <I {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></I>;
export const Close = (p) => <I {...p}><path d="M6 6l12 12M18 6 6 18" /></I>;
export const Drag = (p) => <I {...p}><path d="M5 9h14M5 15h14" /></I>;
export const Repeat = (p) => <I {...p}><path d="M17 2l3 3-3 3" /><path d="M4 11V9a4 4 0 0 1 4-4h12" /><path d="M7 22l-3-3 3-3" /><path d="M20 13v2a4 4 0 0 1-4 4H4" /></I>;
export const RepeatOne = (p) => <I {...p}><path d="M17 2l3 3-3 3" /><path d="M4 11V9a4 4 0 0 1 4-4h12" /><path d="M7 22l-3-3 3-3" /><path d="M20 13v2a4 4 0 0 1-4 4H4" /><path d="M11 10h1.5v5" /></I>;
export const Gear = (p) => <I {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></I>;
export const Wifi = (p) => <I {...p}><path d="M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.8M19 12.9a10 10 0 0 0-2-1.5M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 11 4.6" /><circle cx="12" cy="20" r="1" fill="currentColor" /></I>;
export const Refresh = (p) => <I {...p}><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></I>;
// Karaoke mic with a cable: "lyrics" (the plain Mic is for podcasts)
export const Lyrics = (p) => <I {...p}><circle cx="16" cy="8" r="4.5" fill="currentColor" fillOpacity=".35" /><path d="M12.8 11.2l-6.5 6.5a1.4 1.4 0 0 0 2 2l6.5-6.5" /><path d="M7 19.4c-1 1.9-3 2.6-5 1.9" /></I>;
export const Folder = (p) => <I {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></I>;
export const Moon = (p) => <I {...p}><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></I>;
export const Clock = (p) => <I {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></I>;
export const Spark = (p) => <I {...p}><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" /></I>;
