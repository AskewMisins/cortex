// Touch gestures: swipe a row sideways (add to queue / remove), drag a handle to reorder.
import { useRef, useState } from 'react';

const TRIGGER = 90; // px of horizontal travel that counts as a swipe

// Wraps a row. Horizontal swipe past TRIGGER calls onSwipe(dir). Vertical moves scroll normally.
// `mode`: 'queue' (row slides back, shows "Add to queue") or 'remove' (row slides out, shows "Remove").
export function SwipeRow({ children, onSwipe, mode = 'queue', label, icon }) {
  const [dx, setDx] = useState(0);
  const [anim, setAnim] = useState(false);
  const g = useRef(null);       // gesture state
  const swiped = useRef(false); // swallow the click that follows a swipe

  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    g.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dir: null };
    swiped.current = false;
  };
  const move = (e) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (!s.dir) {
      if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my) * 1.5) {
        s.dir = 'h';
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } else if (Math.abs(my) > 12) { g.current = null; return; }
      else return;
    }
    setAnim(false);
    setDx(Math.abs(mx) > TRIGGER ? Math.sign(mx) * (TRIGGER + (Math.abs(mx) - TRIGGER) * 0.3) : mx);
  };
  const up = () => {
    const s = g.current;
    g.current = null;
    if (!s || s.dir !== 'h') return;
    swiped.current = true;
    setAnim(true);
    if (Math.abs(dx) >= TRIGGER) {
      const dir = dx > 0 ? 'right' : 'left';
      if (mode === 'remove') { setDx(Math.sign(dx) * 500); setTimeout(() => onSwipe(dir), 160); return; }
      navigator.vibrate?.(15);
      onSwipe(dir);
    }
    setDx(0);
  };
  const cancel = () => { g.current = null; setAnim(true); setDx(0); };

  const armed = Math.abs(dx) >= TRIGGER;
  return (
    <div className={`swipe ${mode}`} onClickCapture={(e) => { if (swiped.current) { e.stopPropagation(); e.preventDefault(); swiped.current = false; } }}>
      {dx !== 0 && (
        <div className={'swipe-bg' + (armed ? ' armed' : '')} style={{ justifyContent: dx > 0 ? 'flex-start' : 'flex-end' }} aria-hidden="true">
          {icon}<span>{label}</span>
        </div>
      )}
      <div className="swipe-fg" style={{ transform: `translateX(${dx}px)`, transition: anim ? 'transform .16s ease-out' : 'none' }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}>
        {children}
      </div>
    </div>
  );
}

// Drag-to-reorder list. Rows must all be ROW_H tall. renderRow(item, i, handleProps) draws one row.
export const ROW_H = 64;
export function ReorderList({ items, onMove, renderRow, itemKey }) {
  const [drag, setDrag] = useState(null); // {from, dy}
  const start = useRef(null);

  const handleProps = (i) => ({
    onPointerDown: (e) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      start.current = { y: e.clientY, from: i, id: e.pointerId };
      setDrag({ from: i, dy: 0 });
      navigator.vibrate?.(10);
    },
    onPointerMove: (e) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      e.stopPropagation();
      setDrag({ from: s.from, dy: e.clientY - s.y });
    },
    onPointerUp: (e) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      e.stopPropagation();
      const to = clamp(s.from + Math.round((e.clientY - s.y) / ROW_H), 0, items.length - 1);
      setDrag(null);
      if (to !== s.from) onMove(s.from, to);
    },
    onPointerCancel: () => { start.current = null; setDrag(null); },
    style: { touchAction: 'none' },
  });

  const target = drag ? clamp(drag.from + Math.round(drag.dy / ROW_H), 0, items.length - 1) : -1;
  return (
    <div className="reorder">
      {items.map((it, i) => {
        let y = 0;
        let cls = 'reorder-row';
        if (drag) {
          if (i === drag.from) { y = drag.dy; cls += ' dragging'; }
          else if (drag.from < target && i > drag.from && i <= target) y = -ROW_H;
          else if (drag.from > target && i < drag.from && i >= target) y = ROW_H;
        }
        return (
          <div key={itemKey(it, i)} className={cls} style={{ height: ROW_H, transform: `translateY(${y}px)`, transition: drag && i !== drag.from ? 'transform .12s' : 'none' }}>
            {renderRow(it, i, handleProps(i))}
          </div>
        );
      })}
    </div>
  );
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Swipe the cover art: left = next song, right = previous. The art follows the finger.
export function ArtSwipe({ children, onLeft, onRight, className = 'art-swipe' }) {
  const [dx, setDx] = useState(0);
  const [anim, setAnim] = useState(false);
  const g = useRef(null);
  const down = (e) => { g.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dir: null }; };
  const move = (e) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (!s.dir) {
      if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my) * 1.3) { s.dir = 'h'; e.currentTarget.setPointerCapture?.(e.pointerId); }
      else if (Math.abs(my) > 12) { g.current = null; return; }
      else return;
    }
    setAnim(false);
    setDx(mx);
  };
  const swiped = useRef(0);
  const up = () => {
    const s = g.current;
    g.current = null;
    if (!s || s.dir !== 'h') return;
    swiped.current = Date.now(); // swallow the click that follows a swipe (mini player would open)
    setAnim(true);
    if (dx <= -TRIGGER) { setDx(-400); setTimeout(() => { onLeft(); setAnim(false); setDx(0); }, 150); return; }
    if (dx >= TRIGGER) { setDx(400); setTimeout(() => { onRight(); setAnim(false); setDx(0); }, 150); return; }
    setDx(0);
  };
  const cancel = () => { g.current = null; setAnim(true); setDx(0); };
  return (
    <div className={className} onPointerDown={down} onClickCapture={(e) => { if (Date.now() - swiped.current < 400) { e.stopPropagation(); e.preventDefault(); } }} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
      style={{ transform: `translateX(${dx}px)`, opacity: 1 - Math.min(Math.abs(dx) / 500, 0.6), transition: anim ? 'transform .15s ease-out, opacity .15s' : 'none' }}>
      {children}
    </div>
  );
}
