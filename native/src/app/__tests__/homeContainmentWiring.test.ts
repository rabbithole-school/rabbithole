import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A Convex useQuery rethrows a server error in render, and on a kiosk iPad an
// uncaught render error aborts the app. Home's route and its header menu each
// sit behind a ContainmentBoundary so one failed read shows Try again instead.
describe("native Home render-error containment", () => {
  const home = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../_layout.tsx", import.meta.url), "utf8");

  it("the route's default export wraps the whole Home screen in a boundary", () => {
    expect(home).toMatch(
      /export default function Home\(\) \{\s*return \(\s*<ContainmentBoundary[\s\S]*?<HomeScreen \/>\s*<\/ContainmentBoundary>/,
    );
    // Every Home query lives below the wall, none in the wrapper itself.
    const wrapper = home.slice(
      home.indexOf("export default function Home()"),
      home.indexOf("function HomeLoadFailed()"),
    );
    expect(wrapper).not.toMatch(/use(Query|SmoothedQuery|ContainedQuery)\(/);
  });

  it("files the contained crash and offers a reload", () => {
    expect(home).toContain("reportContainedRenderCrash(error, componentStack)");
    expect(home).toContain("fallback={<HomeLoadFailed />}");
    expect(home).toMatch(/reloadDeliberately\(\(\) =>\s*reloadAppAsync\(/);
  });

  it("the Home header's account menu is contained too", () => {
    expect(layout).toContain("headerRight: () => <ContainedAccountMenuButton />");
    expect(layout).not.toContain("headerRight: () => <AccountMenuButton />");
    expect(layout).toMatch(
      /<ContainmentBoundary[\s\S]*?reportContainedRenderCrash[\s\S]*?<AccountMenuButton \/>\s*<\/ContainmentBoundary>/,
    );
  });
});

// Some readers live at the root of the app, beside or above Home, so Home's
// wall can't contain them: a plain useQuery there turns one failed read into
// an aborted app on "/" (and on every other screen). A Convex query's result
// is shared by every subscriber, so BugReportGate and BedtimeGate, which wrap
// the whole app, rethrew a failed currentUser before Home's boundary could
// catch it. ExternalAppHost keeps the last app it opened mounted, so its
// minute-by-minute credentials read kept running on Home. BadgeAwardOverlay
// (useBadgeAward) sits beside the Stack, and AsamHybridHost (useAsamController)
// wraps the whole app on locked fleet iPads. CodeArtifactWebView is the static
// custom app ExternalAppHost keeps mounted, so its saved-state reads run there
// too. Each reads through useContainedQuery (or its HoldingLast form) instead,
// which returns the error rather than throwing it.
describe("root-level readers outside Home's boundary", () => {
  const layout = readFileSync(new URL("../_layout.tsx", import.meta.url), "utf8");
  const rootReaders = [
    "../../components/bugreport/BugReportGate.tsx",
    "../../components/BedtimeGate.tsx",
    "../../components/ScholarIdentityReveal.tsx",
    "../../components/ExternalAppHost.tsx",
    "../../hooks/useAssignedDeviceCaptureStation.ts",
    "../../hooks/useBadgeAward.ts",
    "../../hooks/useAsamController.ts",
    "../../components/CodeArtifactWebView.tsx",
  ];

  it.each(rootReaders)("%s reads Convex without rethrowing in render", (path) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source).not.toMatch(/\buse(Query|SmoothedQuery)\(/);
    expect(source).not.toMatch(/import \{[^}]*\buseQuery\b[^}]*\} from "convex\/react"/);
    expect(source).toMatch(/\buseContainedQuery(HoldingLast)?\(/);
  });

  it("each of them is still mounted where the comment says", () => {
    expect(layout).toContain("<BugReportGate>");
    expect(layout).toContain("<BedtimeGate renderLayers=");
    expect(layout).toContain("<ScholarIdentityReveal />");
    expect(layout).toContain("<ExternalAppHost />");
    expect(layout).toContain("useAssignedDeviceCaptureStation()");
    expect(layout).toContain("<BadgeAwardOverlay />");
    expect(layout).toContain("<AsamHybridHost>");
    const host = readFileSync(
      new URL("../../components/ExternalAppHost.tsx", import.meta.url),
      "utf8",
    );
    expect(host).toContain("<CodeArtifactWebView");
  });
});
