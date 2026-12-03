/**
 * Pointer drag & drop for a vertical list (mouse, pen and touch, one code path). The dragged row follows the pointer;
 * its neighbours swap places when the pointer crosses their middle; the scroll container scrolls near its edges.
 * Keyboard reordering (grab with Space, move with arrows) and the up/down buttons are handled by the caller.
 */
import { prefersReducedMotion } from '../dom';

export interface DragOptions {
  list: HTMLElement;
  /** Element that starts a drag (the grip button), matched inside each item. */
  handleSelector: string;
  itemSelector: string;
  /** Element that scrolls while dragging near its edges (the sheet). */
  scroller: () => HTMLElement | null;
  onDrop(from: number, to: number): void;
}

const EDGE = 56;
const MAX_SPEED = 14;

export function enableDrag(opts: DragOptions): void {
  const { list, handleSelector, itemSelector } = opts;
  const items = () => [...list.querySelectorAll<HTMLElement>(itemSelector)];
  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  };

  list.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const handle = e.target.closest<HTMLElement>(handleSelector);
    const item = handle?.closest<HTMLElement>(itemSelector);
    if (!handle || !item || !list.contains(item)) return;
    e.preventDefault();

    const from = items().indexOf(item);
    const startY = e.clientY;
    const startTop = item.offsetTop;
    const startListTop = list.getBoundingClientRect().top;
    let lastY = e.clientY;
    let frame = 0;
    let moved = false;

    try {
      handle.setPointerCapture(e.pointerId);
    } catch {}
    item.classList.add('is-dragging');
    list.classList.add('is-sorting');

    const place = () => {
      // Swap with the neighbours whose middle the pointer crossed.
      let next = item.nextElementSibling;
      while (next && lastY > middle(next)) {
        next.after(item);
        next = item.nextElementSibling;
        moved = true;
      }
      let prev = item.previousElementSibling;
      while (prev && lastY < middle(prev)) {
        prev.before(item);
        prev = item.previousElementSibling;
        moved = true;
      }
      // Keep the row under the pointer, compensating for DOM moves and for scrolling.
      const scrolled = list.getBoundingClientRect().top - startListTop;
      const shift = lastY - startY - (item.offsetTop - startTop) - scrolled;
      item.style.transform = `translateY(${shift}px)`;
    };

    const autoScroll = () => {
      const scroller = opts.scroller();
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        let speed = 0;
        if (lastY < r.top + EDGE) speed = -Math.ceil(((r.top + EDGE - lastY) / EDGE) * MAX_SPEED);
        else if (lastY > r.bottom - EDGE) speed = Math.ceil(((lastY - (r.bottom - EDGE)) / EDGE) * MAX_SPEED);
        if (speed && !prefersReducedMotion()) {
          scroller.scrollTop += speed;
          place();
        }
      }
      frame = requestAnimationFrame(autoScroll);
    };
    frame = requestAnimationFrame(autoScroll);

    const onMove = (ev: PointerEvent) => {
      lastY = ev.clientY;
      place();
    };
    const finish = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      item.style.transform = '';
      item.classList.remove('is-dragging');
      list.classList.remove('is-sorting');
      const to = items().indexOf(item);
      if (moved && to !== from && to >= 0) opts.onDrop(from, to);
      else if (moved) opts.onDrop(from, from);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  });
}
