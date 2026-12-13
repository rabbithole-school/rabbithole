import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  addExternalDisplayBridge,
  addSceneConfiguration,
  addSceneManifest,
  addTouchHandlerShimSearchPath,
  MAIN_SCENE_CONFIGURATION,
}: {
  addExternalDisplayBridge: (contents: string) => string;
  addSceneConfiguration: (contents: string) => string;
  addSceneManifest: (
    manifest: Record<string, unknown> | undefined,
  ) => Record<string, unknown>;
  addTouchHandlerShimSearchPath: (podfile: string) => string;
  MAIN_SCENE_CONFIGURATION: string;
} = require("../../../plugins/withExternalDisplay.js");

// The shape of Expo SDK 58's generated AppDelegate, trimmed to what the plugin
// anchors on.
const APP_DELEGATE = [
  "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {",
  "  var window: UIWindow?",
  "",
  "  public override func application(",
  "    _ application: UIApplication,",
  "    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil",
  "  ) -> Bool {",
  "    return super.application(application, didFinishLaunchingWithOptions: launchOptions)",
  "  }",
  "}",
  "",
  "class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {",
  "}",
  "",
].join("\n");

describe("withExternalDisplay", () => {
  it("adds the scene configuration method to a Swift AppDelegate once", () => {
    const configured = addSceneConfiguration(APP_DELEGATE);

    expect(configured).toContain(
      "configurationForConnecting connectingSceneSession",
    );
    expect(addSceneConfiguration(configured)).toBe(configured);
  });

  it("hands the app's own scene to Expo's SceneDelegate, not the library's", () => {
    // Since SDK 58 Expo's SceneDelegate creates the window and starts React
    // Native. The library's main-scene delegate copies AppDelegate.window,
    // which is never set, so routing the app's scene there launches to an
    // empty screen.
    const configured = addSceneConfiguration(APP_DELEGATE);

    expect(MAIN_SCENE_CONFIGURATION).toBe("Default Configuration");
    // Matching the configuration's name would miss: UIKit clears a name that
    // Info.plist doesn't declare, so the library's main scene arrives as nil.
    expect(configured).toContain("configuration.delegateClass == RNExternalSceneDelegate.self");
    expect(configured).not.toContain("configuration.name");
    expect(configured).toContain(
      `name: "${MAIN_SCENE_CONFIGURATION}",\n        sessionRole: connectingSceneSession.role`,
    );
  });

  it("hands a scene restored from an older build to Expo's SceneDelegate", () => {
    // iOS restores a saved session with its saved delegate class and never
    // asks configurationForConnecting. Builds before SDK 58 saved the
    // library's main delegate, so updated iPads would launch to a black window.
    const configured = addSceneConfiguration(APP_DELEGATE);

    expect(configured).toContain(
      "    Self.adoptSavedMainScenes()\n    return super.application(application, didFinishLaunchingWithOptions: launchOptions)",
    );
    expect(configured).toContain(
      "class_getInstanceMethod(RNExternalSceneMainDelegate.self, connect)",
    );
    expect(configured).toContain("scene.delegate = delegate");
    expect(configured.match(/Self\.adoptSavedMainScenes\(\)/g)).toHaveLength(1);
    expect(addSceneConfiguration(configured)).toBe(configured);
  });

  it("refuses an AppDelegate it can't hook into at launch", () => {
    expect(() =>
      addSceneConfiguration(
        "class AppDelegate: ExpoAppDelegate {\n}\n\nclass ReactNativeDelegate {\n}\n",
      ),
    ).toThrow(/didFinishLaunching/);
  });

  it("refuses an Info.plist without the scene it routes the app to", () => {
    expect(() => addSceneManifest(undefined)).toThrow(/Default Configuration/);
    expect(() =>
      addSceneManifest({
        UISceneConfigurations: {
          UIWindowSceneSessionRoleApplication: [
            { UISceneConfigurationName: "Something Else" },
          ],
        },
      }),
    ).toThrow(/Default Configuration/);
  });

  it("adds the Objective-C bridge import once", () => {
    const source = "// Generated bridging header\n";
    const configured = addExternalDisplayBridge(source);

    expect(configured).toContain(
      "#import <RNExternalDisplay/RNExternalDisplayUtils.h>",
    );
    expect(addExternalDisplayBridge(configured)).toBe(configured);
  });

  it("preserves existing scene configuration while enabling multiple scenes", () => {
    const existing = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          { UISceneConfigurationName: "Default Configuration" },
        ],
      },
    };

    expect(addSceneManifest(existing)).toEqual({
      ...existing,
      UIApplicationSupportsMultipleScenes: true,
    });
  });

  it("points only the RNExternalDisplay pod at the touch-handler shim, once", () => {
    const podfile = [
      "target 'native' do",
      "  post_install do |installer|",
      "    react_native_post_install(installer)",
      "  end",
      "end",
      "",
    ].join("\n");

    const configured = addTouchHandlerShimSearchPath(podfile);

    expect(configured).toContain("next unless target.name == 'RNExternalDisplay'");
    expect(configured).toContain('"$(PODS_ROOT)/../RNExternalDisplayShims"');
    expect(configured.indexOf("RNExternalDisplayShims")).toBeLessThan(
      configured.indexOf("react_native_post_install"),
    );
    expect(addTouchHandlerShimSearchPath(configured)).toBe(configured);
    expect(() => addTouchHandlerShimSearchPath("target 'native' do\nend\n")).toThrow(
      /post_install/,
    );
  });
});
