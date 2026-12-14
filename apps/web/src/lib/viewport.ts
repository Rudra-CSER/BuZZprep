/**
 * The height the app fills on phones, as --app-height (styles.css defaults it to 100dvh).
 *
 * An app opened from the iPhone Home Screen runs edge to edge under the status bar, but some iOS
 * versions report its viewport as the screen minus the status bar. 100dvh then stops short and
 * leaves an empty strip under the tab bar about as tall as the status bar. There, and only there,
 * the app takes the screen's own height. Android and browsers keep 100dvh: their system bars sit
 * outside the page, so the screen's height would be too tall.
 */
export function installAppHeight() {
  if (typeof window === 'undefined') return;
  const nav = navigator as Navigator & { standalone?: boolean };
  // navigator.standalone exists only on iOS and iPadOS, and is true only from the Home Screen.
  if (nav.standalone !== true) return;

  const root = document.documentElement;
  const update = () => {
    const portrait = window.innerHeight >= window.innerWidth;
    // iOS keeps screen.width and screen.height in portrait terms whichever way the phone is held.
    const screenHeight = portrait
      ? Math.max(screen.width, screen.height)
      : Math.min(screen.width, screen.height);
    const short = screenHeight - window.innerHeight;
    // Only a strip the size of a status bar is the bug; anything else is left to the browser.
    if (short > 0 && short <= 80) root.style.setProperty('--app-height', `${screenHeight}px`);
    else root.style.removeProperty('--app-height');
  };
  update();
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', () => setTimeout(update, 300));
}
