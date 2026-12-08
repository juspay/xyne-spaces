const {
  createRunOncePlugin,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require('@expo/config-plugins');
const fs = require('fs');
const { readFileIfExists } = require('./utils/fs.cjs');
const path = require('path');

// The Xcode 27 SDK requires UIScene adoption on iOS 27. Expo's template starts React Native when
// the window scene connects; this app still starts it in didFinishLaunching so background launches
// with no scene (PushKit VoIP) run JS, and its SceneDelegate only attaches the window.
const PLUGIN_NAME = 'with-scene-delegate-ios';
const PLUGIN_VERSION = '2.0.0';

// What Expo's AppDelegate template has where React Native used to start.
const TEMPLATE_SCENE_START_COMMENT = `    // The window is created and React Native is started by \`SceneDelegate\` under the
    // scene-based life cycle (required by the iOS 27 SDK).`;

const REACT_NATIVE_START_REPLACEMENT = `    // React Native starts here rather than in \`SceneDelegate\`, so a background launch with no
    // scene (a PushKit VoIP push) still runs JS. \`SceneDelegate\` only attaches the window.
    let rootView = factory.rootViewFactory.view(
      withModuleName: "main",
      initialProperties: nil,
      launchOptions: launchOptions)
    let rootViewController = delegate.createRootViewController()
    delegate.setRootView(rootView, toRootViewController: rootViewController)
    self.rootViewController = rootViewController`;

const SCENE_DELEGATE_SWIFT = `internal import Expo
import UIKit

/// Attaches the window to the React Native root view that \`AppDelegate\` already started.
///
/// \`ExpoAppSceneDelegate\` starts React Native when the scene connects, which never happens on a
/// background PushKit launch, so this app starts it in \`didFinishLaunching\` instead. Everything
/// else (URL, user-activity, quick-action and life-cycle forwarding) is Expo's: under the scene
/// life cycle React Native's Linking only accepts links through its scene API, which Expo's
/// handlers call.
@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  private var appDelegate: AppDelegate? {
    UIApplication.shared.delegate as? AppDelegate
  }

  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene, let appDelegate else { return }

    let window = UIWindow(windowScene: windowScene)
    window.rootViewController = appDelegate.rootViewController
    window.makeKeyAndVisible()
    self.window = window
    appDelegate.window = window

    // Cold-start links, activities and quick actions arrive here instead of in launchOptions.
    // Send them down the same paths a warm one takes.
    if !connectionOptions.urlContexts.isEmpty {
      self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    }
    connectionOptions.userActivities.forEach { self.scene(scene, continue: $0) }
    if let shortcutItem = connectionOptions.shortcutItem {
      self.windowScene(windowScene, performActionFor: shortcutItem) { _ in }
    }
  }

  // React Native outlives the scene, so release the window before a reconnect reuses the root view controller.
  override func sceneDidDisconnect(_ scene: UIScene) {
    window?.rootViewController = nil
    super.sceneDidDisconnect(scene)
    appDelegate?.window = nil
  }
}
`;

function resolveProjectName(config) {
  const fromModRequest = config?.modRequest?.projectName;
  if (fromModRequest) return fromModRequest;

  const iosDir = path.join(config.modRequest.projectRoot, 'ios');
  if (!fs.existsSync(iosDir)) return null;

  const xcodeproj = fs.readdirSync(iosDir).find(entry => entry.endsWith('.xcodeproj'));
  if (!xcodeproj) return null;
  return xcodeproj.replace(/\.xcodeproj$/, '');
}

function resolveAppName(config) {
  return config.name?.replace(/\s+/g, '') || resolveProjectName(config) || 'lotus';
}

function patchAppDelegate(contents) {
  let next = contents;

  if (!next.includes('var rootViewController: UIViewController?')) {
    const anchor = '  var reactNativeFactory: RCTReactNativeFactory?';
    if (!next.includes(anchor)) {
      throw new Error(`[${PLUGIN_NAME}] Could not find "${anchor.trim()}" in AppDelegate.swift.`);
    }
    next = next.replace(anchor, `${anchor}\n  var rootViewController: UIViewController?`);
  }

  if (!next.includes('self.rootViewController = rootViewController')) {
    if (!next.includes(TEMPLATE_SCENE_START_COMMENT)) {
      throw new Error(
        `[${PLUGIN_NAME}] AppDelegate.swift no longer matches the expected Expo template; update the plugin.`,
      );
    }
    next = next.replace(TEMPLATE_SCENE_START_COMMENT, () => REACT_NATIVE_START_REPLACEMENT);
  }

  return next;
}

function withSceneDelegateIOS(config) {
  config = withInfoPlist(config, config => {
    config.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return config;
  });

  config = withDangerousMod(config, [
    'ios',
    async config => {
      const { platformProjectRoot } = config.modRequest;
      const appName = resolveAppName(config);
      const targetDir = path.join(platformProjectRoot, appName);

      fs.writeFileSync(path.join(targetDir, 'SceneDelegate.swift'), SCENE_DELEGATE_SWIFT);

      const appDelegatePath = path.join(targetDir, 'AppDelegate.swift');
      const prev = readFileIfExists(appDelegatePath);
      if (prev === null) {
        throw new Error(`[${PLUGIN_NAME}] ${appDelegatePath} not found.`);
      }
      const next = patchAppDelegate(prev);
      if (next !== prev) fs.writeFileSync(appDelegatePath, next);

      return config;
    },
  ]);

  config = withXcodeProject(config, config => {
    const project = config.modResults;
    const appName = resolveAppName(config);
    const targetUuid = project.getFirstTarget().uuid;
    const group =
      project.findPBXGroupKey({ name: appName }) ||
      project.getFirstProject()?.firstProject?.mainGroup;
    if (!group) {
      throw new Error(`[${PLUGIN_NAME}] Could not resolve PBX group for SceneDelegate.swift.`);
    }

    const filePath = path.join(appName, 'SceneDelegate.swift');
    if (!project.hasFile(filePath)) {
      project.addSourceFile(
        filePath,
        { target: targetUuid, lastKnownFileType: 'sourcecode.swift' },
        group,
      );
    }

    return config;
  });

  return config;
}

module.exports = createRunOncePlugin(withSceneDelegateIOS, PLUGIN_NAME, PLUGIN_VERSION);
