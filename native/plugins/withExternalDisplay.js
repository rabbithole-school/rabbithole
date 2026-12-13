const fs = require("node:fs");
const path = require("node:path");
const {
  withAppDelegate,
  withDangerousMod,
  withInfoPlist,
  withPodfile,
} = require("expo/config-plugins");

// Expo's prebuild registers its SceneDelegate under this name in Info.plist.
// Since SDK 58 that delegate creates the app's window and starts React Native.
const MAIN_SCENE_CONFIGURATION = "Default Configuration";

// The library answers every scene request. For external screens and extra
// windows it returns RNExternalSceneDelegate, which we keep. For the app's own
// scene it returns RNExternalSceneMainDelegate, which copies AppDelegate.window;
// that window no longer exists, so the app would launch to an empty screen.
// Everything but the external delegate goes to Expo's SceneDelegate. Match on
// the delegate class, not the name: the library names its configuration
// "RNExternalSceneMain", Info.plist has no such entry, and UIKit then clears
// the name to nil (seen in a live process). The header carries no nullability,
// so Swift sees an optional result; nil also goes to Expo's scene.
const APP_DELEGATE_METHOD = `
  public func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    guard
      let configuration = RNExternalAppDelegateUtil.application(
        application,
        configurationForConnecting: connectingSceneSession,
        options: options,
        sceneOptions: ["headless": false]
      ),
      configuration.delegateClass == RNExternalSceneDelegate.self
    else {
      return UISceneConfiguration(
        name: "${MAIN_SCENE_CONFIGURATION}",
        sessionRole: connectingSceneSession.role
      )
    }
    return configuration
  }

  // iOS restores a saved scene session with the delegate class it was saved
  // with and never asks the method above. Builds before Expo SDK 58 saved the
  // library's RNExternalSceneMainDelegate, so an updated iPad would restore it
  // and show a black window. Make that delegate hand its scene to Expo's
  // SceneDelegate. Runs from didFinishLaunching, before any scene connects.
  private static func adoptSavedMainScenes() {
    let connect = NSSelectorFromString("scene:willConnectToSession:options:")
    guard let method = class_getInstanceMethod(RNExternalSceneMainDelegate.self, connect) else {
      return
    }
    let handOff: @convention(block) (AnyObject, UIScene, UISceneSession, UIScene.ConnectionOptions) -> Void = {
      _, scene, session, options in
      let delegate = SceneDelegate()
      scene.delegate = delegate
      delegate.scene(scene, willConnectTo: session, options: options)
    }
    method_setImplementation(method, imp_implementationWithBlock(handOff))
  }
`;

const ADOPT_CALL = "    Self.adoptSavedMainScenes()\n";
const LAUNCH_RETURN =
  "    return super.application(application, didFinishLaunchingWithOptions: launchOptions)";

function addSceneConfiguration(contents) {
  if (contents.includes("configurationForConnecting connectingSceneSession")) {
    return contents;
  }

  const anchor = "\n}\n\nclass ReactNativeDelegate";
  if (!contents.includes(anchor)) {
    throw new Error(
      "withExternalDisplay: could not find the AppDelegate class boundary",
    );
  }
  if (!contents.includes(LAUNCH_RETURN)) {
    throw new Error(
      "withExternalDisplay: could not find the end of didFinishLaunching in AppDelegate",
    );
  }
  return contents
    .replace(LAUNCH_RETURN, `${ADOPT_CALL}${LAUNCH_RETURN}`)
    .replace(anchor, `${APP_DELEGATE_METHOD}${anchor}`);
}

function addSceneManifest(manifest) {
  const appScenes =
    manifest?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication ?? [];
  if (
    !appScenes.some(
      (scene) => scene.UISceneConfigurationName === MAIN_SCENE_CONFIGURATION,
    )
  ) {
    throw new Error(
      `withExternalDisplay: Info.plist has no "${MAIN_SCENE_CONFIGURATION}" scene for the app; the AppDelegate hook would hand the app's scene to nothing`,
    );
  }
  return {
    ...manifest,
    UIApplicationSupportsMultipleScenes: true,
  };
}

function addExternalDisplayBridge(contents) {
  const header = "#import <RNExternalDisplay/RNExternalDisplayUtils.h>";
  if (contents.includes(header)) return contents;
  return `${contents.trimEnd()}\n${header}\n`;
}

// react-native-external-display 0.6.6 (its last release) imports
// "RCTSurfaceTouchHandler.h" by bare name. Since React Native 0.87, React ships
// prebuilt and that header is only reachable as <React/RCTSurfaceTouchHandler.h>,
// so the pod stops compiling. Rather than edit node_modules, give that one pod
// a search path holding a header that forwards to the real one.
const TOUCH_HANDLER_SHIM_DIR = "RNExternalDisplayShims";
const TOUCH_HANDLER_SHIM = `// Written by plugins/withExternalDisplay.js; see the note there.
#import <React/RCTSurfaceTouchHandler.h>
`;
const PODFILE_MARKER = "# withExternalDisplay: touch-handler header shim";
const PODFILE_SNIPPET = `    ${PODFILE_MARKER}
    installer.pods_project.targets.each do |target|
      next unless target.name == 'RNExternalDisplay'
      target.build_configurations.each do |build_config|
        paths = build_config.build_settings['HEADER_SEARCH_PATHS'] || ['$(inherited)']
        paths = [paths] if paths.is_a?(String)
        build_config.build_settings['HEADER_SEARCH_PATHS'] =
          paths + ['"$(PODS_ROOT)/../${TOUCH_HANDLER_SHIM_DIR}"']
      end
    end
`;

function addTouchHandlerShimSearchPath(podfile) {
  if (podfile.includes(PODFILE_MARKER)) return podfile;
  const anchor = "  post_install do |installer|\n";
  if (!podfile.includes(anchor)) {
    throw new Error("withExternalDisplay: could not find the Podfile post_install hook");
  }
  return podfile.replace(anchor, `${anchor}${PODFILE_SNIPPET}`);
}

function withExternalDisplay(config) {
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = addSceneManifest(
      cfg.modResults.UIApplicationSceneManifest,
    );
    cfg.modResults.UIRequiresFullScreen = false;
    return cfg;
  });

  config = withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== "swift") {
      throw new Error("withExternalDisplay: expected a Swift AppDelegate");
    }
    cfg.modResults.contents = addSceneConfiguration(cfg.modResults.contents);
    return cfg;
  });

  config = withPodfile(config, (cfg) => {
    cfg.modResults.contents = addTouchHandlerShimSearchPath(cfg.modResults.contents);
    return cfg;
  });

  return withDangerousMod(config, [
    "ios",
    async (cfg) => {
      const root = cfg.modRequest.platformProjectRoot;
      const projectName = cfg.modRequest.projectName;
      const headerPath = path.join(root, projectName, `${projectName}-Bridging-Header.h`);
      const contents = fs.readFileSync(headerPath, "utf8");
      fs.writeFileSync(headerPath, addExternalDisplayBridge(contents));

      const shimDir = path.join(root, TOUCH_HANDLER_SHIM_DIR);
      fs.mkdirSync(shimDir, { recursive: true });
      fs.writeFileSync(path.join(shimDir, "RCTSurfaceTouchHandler.h"), TOUCH_HANDLER_SHIM);
      return cfg;
    },
  ]);
}

module.exports = withExternalDisplay;
module.exports.addExternalDisplayBridge = addExternalDisplayBridge;
module.exports.addSceneConfiguration = addSceneConfiguration;
module.exports.addSceneManifest = addSceneManifest;
module.exports.addTouchHandlerShimSearchPath = addTouchHandlerShimSearchPath;
module.exports.MAIN_SCENE_CONFIGURATION = MAIN_SCENE_CONFIGURATION;
