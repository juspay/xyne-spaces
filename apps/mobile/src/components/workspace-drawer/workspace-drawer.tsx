import { memo, useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { BackHandler, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Drawer, useDrawerProgress } from 'react-native-drawer-layout';
import Animated, { Extrapolation, interpolate, useAnimatedStyle } from 'react-native-reanimated';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { CreateWorkspaceDialog } from './create-workspace-dialog';
import { WorkspaceListPanel } from './workspace-list-panel';
import { WorkspaceDrawerContext } from './workspace-drawer-context';

const DRAWER_WIDTH_RATIO = 0.84;
const DRAWER_MAX_WIDTH = 380;

/** Dims the app as it slides aside, in step with the drawer. */
const APP_DIM = 'rgba(0, 0, 0, 0.45)';

/** How far the drawer's contents rise into place as it opens. */
const CONTENT_RISE = 20;

/**
 * The drawer stays still behind the app, and the app slides right to uncover
 * it: the tabs, the header and the tab bar move as one page, dimmed as they go.
 */
const DRAWER_TYPE = 'back';

/**
 * The hairline down the app's leading edge, so the page reads as lifted off the
 * drawer. Shown within the first tenth of the slide, and gone once it is shut.
 */
function AppEdge({ color }: { color: string }): ReactElement {
  const progress = useDrawerProgress();

  const edgeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0, 0.1], [0, 1], Extrapolation.CLAMP),
  }));

  return (
    <Animated.View
      pointerEvents='none'
      style={[styles.edge, { backgroundColor: color }, edgeAnimatedStyle]}
    />
  );
}

/**
 * Shows the drawer only in the strip the app has slid off.
 *
 * Under 'back' the library keeps the drawer beneath the app by animating both
 * views' `zIndex`, and a React commit landing mid-close (closing re-renders the
 * drawer) can leave the two level for a while. The drawer, later in the tree,
 * then drew its full width over the sliding app until the slide ended. Clipped
 * to the uncovered strip, it covers nothing whichever way they are stacked.
 *
 * Two transforms rather than an animated width, so no frame re-lays it out:
 * the outer view slides its clip in from the left, the inner one slides back by
 * as much to hold the contents still.
 */
function UncoveredStrip({
  width,
  color,
  children,
}: {
  width: number;
  color: string;
  children: ReactNode;
}): ReactElement {
  const progress = useDrawerProgress();

  const clipAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -width * (1 - progress.get()) }],
  }));
  const holdAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: width * (1 - progress.get()) }],
  }));

  return (
    <Animated.View style={[styles.clip, clipAnimatedStyle]}>
      <Animated.View style={[styles.fill, { backgroundColor: color }, holdAnimatedStyle]}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/** The drawer's contents, fading and rising into place as the app slides off them. */
function DrawerContents({ children }: { children: ReactNode }): ReactElement {
  const progress = useDrawerProgress();

  const contentsAnimatedStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [
      {
        translateY: interpolate(progress.get(), [0, 1], [CONTENT_RISE, 0], Extrapolation.CLAMP),
      },
    ],
  }));

  return <Animated.View style={[styles.fill, contentsAnimatedStyle]}>{children}</Animated.View>;
}

/**
 * The workspace switcher, wrapped around the tab navigator.
 *
 * Built on `react-native-drawer-layout` — the component `expo-router/drawer`
 * uses internally — rather than the Drawer *navigator*. The switcher holds no
 * routes, so a navigator would buy nothing while forcing `(tabs)` under a new
 * group and rewriting every route path, `unstable_settings.anchor`, and the
 * segment-based tab detection that depends on them.
 *
 * Everything that moves follows the library's progress value on the UI thread:
 * the slide, the dim (the library's own overlay, which travels with the app
 * under 'back'), the app's edge and the contents' fade. React renders only when
 * it opens or closes.
 *
 * `children` is the tab tree. It arrives as an already-created element, so the
 * open/close state living here re-renders only this wrapper and the context
 * consumers — never the tabs.
 */
export const WorkspaceDrawer = memo(function WorkspaceDrawer({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const drawerBg = useCSSVariable('--color-tabs-screen') as string;
  const edgeColor = useCSSVariable('--color-settings-row-divider') as string;

  const [isOpen, setIsOpen] = useState(false);
  const [isCreateWorkspaceOpen, setIsCreateWorkspaceOpen] = useState(false);

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  // The dialog comes up as the drawer slides shut, over whichever tab it
  // uncovers, rather than as a page of its own.
  const openCreateWorkspace = useCallback(() => {
    close();
    setIsCreateWorkspaceOpen(true);
  }, [close]);

  const contextValue = useMemo(
    () => ({ open, close, openCreateWorkspace }),
    [close, open, openCreateWorkspace],
  );

  const drawerWidth = Math.min(width * DRAWER_WIDTH_RATIO, DRAWER_MAX_WIDTH);
  // Clear: the strip below paints the drawer, and only where it is uncovered.
  const drawerStyle = useMemo(
    () => ({ width: drawerWidth, backgroundColor: 'transparent' }),
    [drawerWidth],
  );

  // Android back closes the drawer. `react-native-drawer-layout` registers no
  // back handler of its own. Scoped to focus so it stops competing once a
  // screen is pushed over the tabs.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android' || !isOpen) {
        return;
      }
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        close();
        return true;
      });
      return (): void => subscription.remove();
    }, [close, isOpen]),
  );

  const renderDrawerContent = useCallback(
    (): ReactNode => (
      <UncoveredStrip width={drawerWidth} color={drawerBg}>
        <View style={[styles.fill, { paddingTop: insets.top + 12, paddingBottom: insets.bottom }]}>
          <DrawerContents>
            <WorkspaceListPanel />
          </DrawerContents>
        </View>
      </UncoveredStrip>
    ),
    [drawerBg, drawerWidth, insets.bottom, insets.top],
  );

  return (
    <WorkspaceDrawerContext.Provider value={contextValue}>
      <Drawer
        // Painted like the drawer, so nothing but the drawer shows wherever the
        // sliding app uncovers it.
        style={{ backgroundColor: drawerBg }}
        open={isOpen}
        onOpen={open}
        onClose={close}
        drawerType={DRAWER_TYPE}
        drawerPosition='left'
        overlayStyle={{ backgroundColor: APP_DIM }}
        // One pan gesture drives both directions in this library, but its hitSlop
        // is the full drawer while open and only a 32px edge strip while closed.
        // Gating on `isOpen` therefore buys swipe-to-close without arming an
        // edge-swipe-to-open that would compete with the DM list's own row swipes.
        swipeEnabled={isOpen}
        drawerStyle={drawerStyle}
        renderDrawerContent={renderDrawerContent}
      >
        <View style={styles.fill}>
          {children}
          <AppEdge color={edgeColor} />
        </View>
      </Drawer>
      <CreateWorkspaceDialog open={isCreateWorkspaceOpen} onOpenChange={setIsCreateWorkspaceOpen} />
    </WorkspaceDrawerContext.Provider>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { flex: 1, overflow: 'hidden' },
  edge: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: StyleSheet.hairlineWidth,
  },
});
