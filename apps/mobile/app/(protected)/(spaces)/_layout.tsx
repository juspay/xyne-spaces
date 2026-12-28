import { useCallback, useMemo, type ReactElement } from 'react';
import { Redirect, Tabs } from 'expo-router';
import { Platform, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { PortalHost } from '@/src/components/primitives/portal';
import { TAB_OVERLAY_PORTAL_HOST } from '@/src/components/tab-pager/tab-overlay-portal';
import { WorkspaceDrawer } from '@/src/components/workspace-drawer';
import { AppTabBar, TabScreens, useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import { TabBarMetricsContext } from '@/src/hooks/tabBarMetrics';
import { CustomizeTrayView } from '@/src/features/tab-customization';
import { Tray, useTray } from '@/src/ui/tray';
import { isFlagOn } from '@/src/flags';
import { SPACES_INITIAL_TAB, tabRoute } from '@/src/navigation/routes';
import { FreezeOnBlur } from '@/src/navigation/freeze-on-blur';

import { QuickActionSheets } from '@/src/features/quick-actions';

import { SpacesHeaderProvider } from './_header-provider';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Expo Router requires this export name.
export const unstable_settings = { anchor: SPACES_INITIAL_TAB } as const;

/**
 * Menu destinations are reached rarely, so their trees suspend on blur. The
 * three pill tabs are left unfrozen on purpose: they are the hot path, and
 * unfreezing re-renders the whole subtree inside the commit that switches the
 * tab — the very stall preloading exists to remove.
 */
const MENU_SCREENS: ReadonlySet<string> = new Set([
  TabScreens.Calls,
  TabScreens.Threads,
  TabScreens.MorningBrief,
  TabScreens.Bookmarks,
  TabScreens.DraftsSent,
  TabScreens.Recordings,
  TabScreens.XyneDesks,
]);

function menuScreenLayout({
  route,
  children,
}: {
  route: { key: string; name: string; isPreloaded?: true };
  children: ReactElement;
}): ReactElement {
  if (Platform.OS !== 'android' || !MENU_SCREENS.has(route.name)) return children;
  return <FreezeOnBlur route={route}>{children}</FreezeOnBlur>;
}

type SpacesTabsProps = {
  screenOptions: { headerShown: boolean; sceneStyle: { backgroundColor: string } };
};

/**
 * The navigator, inside `<Tray.Root>` so the bar can open it.
 *
 * Customize is a tray view now rather than a pushed route, and the thing that
 * opens it is a button in the bar — so the opener has to come from above the
 * bar. Keeping the tray in the shell is also what stops the navigation feature
 * importing the customization feature that already imports it back.
 */
function SpacesTabs({ screenOptions }: SpacesTabsProps): ReactElement {
  const { setOpen } = useTray();
  const openCustomize = useCallback(() => setOpen(true), [setOpen]);

  /**
   * States the bar's height for anything positioning itself above it.
   *
   * React Navigation measures this bar as zero — it is a custom `tabBar` drawn
   * with `StyleSheet.absoluteFill` so the menu and its backdrop can cover the
   * screen — so `BottomTabBarHeightContext` would park every floating button
   * inside the pill.
   */
  const barHeight = useSpacesTabBarHeight();
  const metrics = useMemo(() => ({ height: barHeight }), [barHeight]);

  return (
    <TabBarMetricsContext.Provider value={metrics}>
      <Tabs
        tabBar={props => <AppTabBar {...props} onCustomize={openCustomize} />}
        backBehavior='history'
        screenLayout={menuScreenLayout}
        screenOptions={screenOptions}
      >
        <Tabs.Screen name={TabScreens.Channels} />
        <Tabs.Screen name={TabScreens.Dms} />
        <Tabs.Screen name={TabScreens.Activity} />
        <Tabs.Screen name={TabScreens.Calls} />
        <Tabs.Screen name={TabScreens.Threads} />
        <Tabs.Screen name={TabScreens.MorningBrief} />
        <Tabs.Screen name={TabScreens.Bookmarks} />
        <Tabs.Screen name={TabScreens.DraftsSent} />
        <Tabs.Screen name={TabScreens.Recordings} />
        <Tabs.Screen name={TabScreens.XyneDesks} />
      </Tabs>
    </TabBarMetricsContext.Provider>
  );
}

export default function SpacesLayout(): ReactElement {
  // React Navigation paints every scene with its own theme background (a light
  // grey) otherwise, which shows through as a flash on any frame the screen has
  // not painted yet.
  const sceneBackground = useCSSVariable('--color-tabs-screen') as string;
  const screenOptions = useMemo(
    () => ({ headerShown: false, sceneStyle: { backgroundColor: sceneBackground } }),
    [sceneBackground],
  );
  const shellStyle = useMemo(
    () => ({ flex: 1, backgroundColor: sceneBackground }),
    [sceneBackground],
  );

  // The mirror of the guard in `(tabs)/_layout.tsx`. One flag decides, so the
  // two can never both redirect. Below the hooks, not above: an early return
  // before them changes the hook order between renders.
  if (!isFlagOn('ui.shell')) {
    return <Redirect href={tabRoute('dms')} />;
  }

  return (
    <WorkspaceDrawer>
      {/*
        Paints the shell's own background, so a frame with no scene attached
        still has something to show.

        `WorkspaceDrawer` paints its wrapper in the drawer's colour, assuming
        the content always covers it. That holds in the classic shell, whose
        pages live in one always-mounted `TabPager`. Here every tab is a
        detachable screen with `animation: 'none'`, so the outgoing one detaches
        in the same commit the incoming one first renders — and the only node
        carrying a background is the scene itself, leaving one frame of the
        bare wrapper.

        Inside the drawer content on purpose: this slides with the app as the
        drawer opens, uncovering the drawer rather than the wrapper.
      */}
      <View style={shellStyle}>
        <SpacesHeaderProvider>
          <Tray.Root defaultView='customize'>
            <SpacesTabs screenOptions={screenOptions} />
            {/*
              List FABs and their dim render through this host so they can cover
              the header and the bar, which they cannot do from inside a scene.
              After <Tabs> so it paints above the bar. The tray below is a native
              presentation, so it covers the FABs on its own.
            */}
            <PortalHost name={TAB_OVERLAY_PORTAL_HOST} />
            {/*
              The surfaces the quick-action button opens. One copy for the
              shell, not one per tab — see `QuickActionSheets`.
            */}
            <QuickActionSheets />
            {/*
              Not draggable. Morphlet's card pans as one native gesture, which
              wins over the list's own press-and-hold reorder, so holding a row
              moved the tray instead. Dismissal is the close button, Save and
              the backdrop.
            */}
            <Tray.Content draggable={false}>
              <CustomizeTrayView />
            </Tray.Content>
          </Tray.Root>
        </SpacesHeaderProvider>
      </View>
    </WorkspaceDrawer>
  );
}
