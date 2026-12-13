/**
 * The element that scrolls the page. On phones the app shell scrolls its main area, so the top
 * and tab bars stay put; on wider screens (and outside the shell) the window scrolls.
 */
export function pageScroller(): HTMLElement | null {
  const main = document.querySelector('main');
  if (main && /(auto|scroll)/.test(getComputedStyle(main).overflowY)) return main;
  return null;
}

/** Scroll the page so `el` sits `offset` px below the top of the scrolling area. */
export function scrollPageToElement(el: HTMLElement, offset = 0) {
  const scroller = pageScroller();
  const top = el.getBoundingClientRect().top + offset;
  if (scroller) {
    const target = top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, target), behavior: 'instant' as ScrollBehavior });
  } else {
    window.scrollTo({
      top: Math.max(0, top + window.scrollY),
      behavior: 'instant' as ScrollBehavior,
    });
  }
}
