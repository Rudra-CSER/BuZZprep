import { useEffect, useLayoutEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router';
import { StatusBarBackdrop } from '@/components/StatusBarBackdrop';
import { NavRail } from './components/NavRail';
import { Sidebar } from './components/Sidebar';
import { TabBar } from './components/TabBar';
import { TopBar } from './components/TopBar';
import { useNotificationLinks } from './hooks/useNotificationLinks';
import { useOnline } from './hooks/useOnline';

/**
 * The signed-in layout, one per screen size:
 * - phones: an ink top bar wrapped around the Dynamic Island, the page as a sheet tucked under its
 *   rounded corners, and a tab bar above the home indicator. The shell is pinned to the screen,
 *   exactly one screen tall (--app-height), and only the page between the bars scrolls, so neither bar moves when the page scrolls,
 *   bounces, or Safari's toolbar grows and shrinks;
 * - tablets, and phones held sideways: a narrow ink rail;
 * - laptops and desktops: an ink sidebar with your plan and your account.
 */
export function AppShell() {
  useNotificationLinks();
  const online = useOnline();
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // On phones the page scrolls inside <main>, which stays mounted: start each page at its top.
  // A layout effect, so it runs before a page's own effects that scroll somewhere on purpose.
  useLayoutEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [pathname]);

  // The edges around the app take the bars' colours while it's on screen (styles.css).
  useEffect(() => {
    document.documentElement.classList.add('phone-shell');
    return () => document.documentElement.classList.remove('phone-shell');
  }, []);

  return (
    <div className="fixed inset-x-0 top-0 flex h-[var(--app-height)] flex-col overflow-hidden bg-chrome md:static md:h-auto md:min-h-dvh md:flex-row md:overflow-visible md:bg-background">
      <TopBar online={online} />
      <NavRail online={online} />
      <Sidebar online={online} />
      <main
        ref={main}
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-background pb-8 [--app-top:0px] md:overflow-visible md:pb-[calc(3rem+var(--safe-bottom))] md:pr-[var(--safe-right)] md:[--app-top:var(--safe-top)]"
      >
        <Outlet />
      </main>
      <TabBar />
      <StatusBarBackdrop className="hidden md:block" />
    </div>
  );
}
