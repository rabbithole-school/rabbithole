import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useConvexAuth } from "@convex-dev/auth/react";
import { reloadAppAsync } from "expo";
import { Stack, useRouter, useFocusEffect } from "expo-router";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  type PressableProps,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import Svg, { Circle, Rect, Defs, RadialGradient, Stop } from "react-native-svg";
import { Dimensions } from "react-native";
import PagerView from "react-native-pager-view";
import Animated, {
  runOnJS,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { AppLauncher } from "@/components/AppLauncher";
import { PushRows, useLivePushes } from "@/components/FocusStrip";
import { ArchivedSessions } from "@/components/ArchivedSessions";
import { ProposeQuestButton, QuestProposalList } from "@/components/QuestProposalRows";
import { DevManipulativeLauncher } from "@/components/EmbeddedWebLaunchButton";
import { ContainmentBoundary } from "@/components/ContainmentBoundary";
import {
  PracticePlaylistCard,
  PracticePlaylistUnavailable,
} from "@/components/practice/PracticePlaylistCard";
import { CheckInHomeCard } from "@/components/practice/CheckInHomeCard";
import { MapHomeCard } from "@/components/MapHomeCard";
import { MapCompletionCard } from "@/components/MapCompletionCard";
import { ScholarCalculatorLicenseCard } from "@/components/ScholarCalculatorLicenseCard";
import {
  PrepActivityCards,
  PrepEntryCard,
} from "@/components/ScholarPrepCards";
import {
  SessionsTitleSwitcher,
  type SessionsView,
} from "@/components/SessionsSwitcher";
import { PeerTrails } from "@/components/PeerTrails";
import { UnitBand } from "@/components/UnitBand";
import { ScholarHomeTabs } from "@/components/ScholarHomeTabs";
import { usePrewarmSessions } from "@/hooks/usePrewarmSessions";
import { PlannedTodayCard } from "@/components/PlannedTodayCard";
import { ComingUpCard } from "@/components/ComingUpCard";
import { ScholarPrepSections } from "@/components/ScholarPrepSections";
import { TodaysWonders, WonderStarters } from "@/components/WonderLists";
import type { WonderBoxHandle } from "@/components/WonderBox";
import { BirthdayConfetti } from "@/components/BirthdayConfetti";
import { HouseIcon, SunHorizonIcon, TargetIcon } from "@/components/PrepIcons";
import { api, type Id } from "@/lib/convex";
import {
  reloadDeliberately,
  reportContainedRenderCrash,
} from "@/lib/appHealthMonitor";
import {
  connectionLooksStuck,
  convexServerReachable,
} from "@/lib/stuckConnection";
import { hasLearnerContext } from "@/lib/learnerContext";
import { tuning, useTuningValue } from "@/lib/homeGestureTuning";
import { FORCE_ALL_HOME_CARDS } from "@/lib/homeDevForce";
import { HOME_GAP, HOME_LABEL_GAP, HOME_SECTION_GAP } from "@/lib/homeRhythm";
import { HomeSection, HomeSectionHead } from "@/components/HomeSection";
import { DismissButton } from "@/components/ui/DismissButton";
import { DueChip, StatusChip } from "@/components/ui/DueChip";
import {
  OPEN_FROM_CLASS_HEADING,
  openUntilPhrase,
} from "../../vendor/shared/openUntil";
import { EmptyState } from "@/components/ui/EmptyState";
import { openWebActivity } from "@/lib/externalAppHost";
import { openGameActivity } from "@/lib/gameHost";
import { webEmbedUrlError } from "@/lib/webEmbedConfig";
import { isWithinPrepTime } from "@/lib/prepTime";
import {
  homeTabIndexForKey,
  homeTabKeyForIndex,
  homeTabPageKeys,
} from "@/lib/homeTabPager";
import { fonts, palette, useColors } from "@/theme";
import { useRoomTurnPhase } from "@/hooks/useRoomTurnPhase";
import { useActiveRoomCues } from "@/hooks/useActiveRoomCues";
import { useInstitutionDay } from "@/hooks/useInstitutionDay";
import { useContainedQuery } from "@/hooks/useContainedQuery";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";
import { RoomCueBanner } from "@/components/RoomCueBanner";
import { RestOverlay } from "@/components/RestOverlay";
import {
  isWelcomeGated,
  pickLiveFocus,
  prioritizeFocusedUnit,
  type PlateClassFocus,
} from "../../vendor/shared/classFocus";
import {
  isBirthdayOnDayKey,
  scholarBirthdayAcknowledgement,
} from "../../vendor/shared/birthday";
import {
  OVERSIGHT_LINE,
  RELATIONAL_LINE,
} from "../../vendor/shared/admonishments";
import {
  liveFocusLine,
  roomClockForFocus,
} from "../../vendor/shared/roomTurn";
import { dayKeyForTimezone } from "../../vendor/shared/institutionDay";
import {
  buildNowDigest,
  deriveHomeTabs,
  filterArchivedRowsForTab,
  filterRowsForTab,
  focusSectionLabel,
  groupHomeRowsByUnit,
  isWithinScheduleWindow,
  matchRowsToFocusOrder,
  pickCurrentBlock,
  PICK_UP_HEADING,
  pickUpRows,
  onYourList,
  yourListRowsForTab,
  type ScholarHomeTab,
} from "../../vendor/shared/scholarHomeNow";
import {
  HOMEWORK_SECTION_HEADING,
  buildYourList,
  homeworkListRowMeta,
  homeworkRowCta,
  opensOfflinePage,
  showsHomeworkDueChip,
  type HomeworkClosures,
  type HomeworkCta,
  type HomeworkWeek,
} from "../../vendor/shared/homeworkList";
import { homeworkDueStatus } from "../../vendor/shared/homeworkWeek";
import { FIELD_TRIP_TODAY, fieldTripDetail } from "../../vendor/shared/fieldTrips";
import { HOME_ARCHIVE_COPY } from "../../vendor/shared/homeArchive";
import { proposalCoverage, proposalRowCount } from "../../vendor/shared/questRows";
import { serverErrorMessage } from "../../vendor/shared/serverErrorMessage";

// iPad-first: a centered reading-width column (works in landscape + portrait).
const COLUMN_MAX_WIDTH = 720;

// --- Sky pull, driven by native top-overscroll -----------------------------
// The Earth→Sky transition is no longer a separate Pan gesture fighting the
// list for touches. Instead we let the list rubber-band at the top (the iOS
// pull-to-refresh idiom) and map that overscroll → skyProgress in the scroll
// handler, so a pull ANYWHERE on the list — including the side margins — drives
// the sky, and short content still bounces (alwaysBounceVertical). Every feel
// parameter (pull distance, resistance, commit thresholds, parallax, sky-peek)
// is a live shared value in `@/lib/homeGestureTuning`. (The on-device tuning
// panel used to dial these in was removed once the feel settled — revert the
// PR that removed it to bring the panel back.) See the scroll handler +
// animated styles in Home for how each is applied.
// Cast back to the generic SectionList type so JSX keeps its Item/Section
// typing (createAnimatedComponent widens the generics to `unknown`); the
// reanimated onScroll handler is accepted on the resulting component.
const AnimatedSectionList =
  Animated.createAnimatedComponent(SectionList) as unknown as typeof SectionList;
const HOME_REFRESH_FEEDBACK_MS = 600;
/** Space — the sky backdrop's far stop, and the surface an unlocked-sky Quests
 *  page paints so its horizon sits against space rather than the page grey. */
const SPACE_BG = "#05060c";

type HomeSyncClient = Pick<
  ReturnType<typeof useConvex>,
  "connectionState" | "subscribeToConnectionState"
>;

function waitForHomeSync(client: HomeSyncClient, timeoutMs = 10_000) {
  const isSynced = () => {
    const state = client.connectionState();
    return state.isWebSocketConnected && !state.hasInflightRequests;
  };
  if (isSynced()) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let unsubscribe = () => {};
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error("Timed out waiting for Home data to sync"));
    }, timeoutMs);
    const settleIfSynced = () => {
      if (!isSynced()) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve();
    };
    unsubscribe = client.subscribeToConnectionState(settleIfSynced);
    settleIfSynced();
  });
}

type PlateRow = {
  sessionId: Id<"sessions"> | null;
  title: string;
  lastTouched: number;
  notStarted: boolean;
  activityKind:
    | "online"
    | "offline"
    | "shareBack"
    | "web"
    | "problem_set"
    | "game"
    | "simulator"
    | "vibecode";
  practiceSkillKey: string | null;
  origin: "classFocus" | "homework" | "is";
  activityId: Id<"activities"> | null;
  unitId: Id<"units"> | null;
  unitTitle: string | null;
  unitEmoji: string | null;
  unitCompletedCount: number | null;
  unitActivityCount: number | null;
  assignmentId?: Id<"assignments">;
  teacherName?: string;
  description: string | null;
  etaMinutes: number | null;
  lastMessagePreview: string | null;
  isContinuation?: boolean;
  isReopenedComplete: boolean;
  // Choice lessons: when set, this row is one option in a "pick N of these"
  // menu (grouped by choiceLessonId into a ChoiceMenuCard). See scholarPlate.ts.
  choiceLessonId?: Id<"lessons"> | null;
  choicePickCount?: number | null;
  choicePickedCount?: number | null;
  choiceOptionCount?: number | null;
  // Tab-filter fields added by Stage A backend (scholarPlate.ts):
  subject: string | null;
  /** The row's subject for a person to read (Homework). Optional for an
   *  older backend during deploy skew; falls back to `subject`. */
  subjectLabel?: string | null;
  dueAt: number | null;
  endsAt: number | null;
  /** Open-until work (vendored shared/openUntil.ts): when its window closes.
   *  Optional for an older backend during deploy skew. */
  openUntil?: number | null;
  // The session holds an app the scholar built — the row also lists on Apps.
  isApp?: boolean;
  // An app the scholar sent to their teacher: it lists on Apps only.
  appSent?: boolean;
};
type QuestEmptyRow = { kind: "quest-empty" };
// The scholar's proposals and the Quests approved from them, at the head of
// Your Quests on the Quests tab (components/QuestProposalRows, TRA-695).
type QuestProposalsRow = { kind: "quest-proposals" };
// A run of choice options (same choiceLessonId) collapsed into one menu card.
type ChoiceGroupRow = {
  kind: "choice-group";
  lessonId: string;
  options: PlateRow[];
};
type UnitActivityGroupRow = {
  kind: "unit-group";
  key: string;
  rows: PlateRow[];
};
type SectionRow =
  | PlateRow
  | QuestEmptyRow
  | QuestProposalsRow
  | ChoiceGroupRow
  | UnitActivityGroupRow;

// Collapse choice-option rows (sharing a choiceLessonId) into a single
// ChoiceGroupRow at the position of the first option; pass everything else
// through untouched.
function groupChoiceRows(rows: PlateRow[]): SectionRow[] {
  const out: SectionRow[] = [];
  const groupAt = new Map<string, number>();
  for (const r of rows) {
    if (r.choiceLessonId) {
      const key = String(r.choiceLessonId);
      const at = groupAt.get(key);
      if (at === undefined) {
        groupAt.set(key, out.length);
        out.push({ kind: "choice-group", lessonId: key, options: [r] });
      } else {
        (out[at] as ChoiceGroupRow).options.push(r);
      }
    } else {
      out.push(r);
    }
  }
  return out;
}

function groupPlateRows(rows: PlateRow[]): SectionRow[] {
  return groupHomeRowsByUnit(rows).flatMap((group) => {
    const displayRows = groupChoiceRows(group.rows);
    const containsChoiceGroup = displayRows.some(
      (row) => "kind" in row && row.kind === "choice-group",
    );
    if (
      group.unitId !== null &&
      group.rows.length > 1 &&
      !containsChoiceGroup
    ) {
      return [{ kind: "unit-group", key: group.key, rows: group.rows }];
    }
    return displayRows;
  });
}

function sectionRowKey(item: SectionRow, index: number): string {
  if (!("kind" in item)) {
    return `${String(item.sessionId ?? item.activityId ?? "row")}:${index}`;
  }
  if (item.kind === "choice-group") return `choice:${item.lessonId}:${index}`;
  if (item.kind === "unit-group") return `${item.key}:${index}`;
  return `${item.kind}:${index}`;
}

type OnboardingPin = {
  unitId: Id<"units">;
  assignmentId: Id<"assignments"> | null;
  activityId: Id<"activities">;
  sessionId: Id<"sessions"> | null;
  nextBeatTitle: string;
  emoji: string | null;
  completedCount: number;
  totalCount: number;
};

// Spacing-harness content only (FORCE_ALL_HOME_CARDS); unreachable in prod.
const DEMO_ONBOARDING_PIN = {
  unitId: "demo" as unknown as Id<"units">,
  assignmentId: null,
  activityId: "demo" as unknown as Id<"activities">,
  sessionId: null,
  nextBeatTitle: "What are you curious about?",
  emoji: "🧭",
  completedCount: 1,
  totalCount: 4,
} satisfies OnboardingPin;

function sectionMeta(c: ReturnType<typeof useColors>): Record<
  PlateRow["origin"],
  { heading: string; tint: string; subtle: string; muted: string }
> {
  return {
    classFocus: {
      // Replaced in buildSectionsFor by focusSectionLabel ("In class now" /
      // "From class today"), the one name the Now tab uses for this work.
      heading: "In class now",
      tint: c.violet,
      subtle: c.violetSubtle,
      muted: c.violetMuted,
    },
    homework: {
      heading: "Homework",
      tint: c.orange,
      subtle: c.orangeSubtle,
      muted: c.orangeMuted,
    },
    is: {
      heading: "Quests",
      tint: c.cyan,
      subtle: c.cyanSubtle,
      muted: c.cyanMuted,
    },
  };
}
const ORDER: PlateRow["origin"][] = ["classFocus", "homework", "is"];

/**
 * The Home route behind one render-error wall. Home mounts dozens of Convex
 * subscriptions, and `useQuery` rethrows a server error in render; with
 * nothing between them and the root boundary, one failed read aborted the app
 * on a kiosk iPad (bug reports: "JS render crash (Error): Convex server error"
 * on "/"). Contained, the scholar sees a calm Try again instead, and the crash
 * is still filed under the same signature. Try again reloads the JS bundle: a
 * failed read the header menu shares stays cached on the client until every
 * subscriber is gone, so a remount alone could rethrow at once.
 */
export default function Home() {
  return (
    <ContainmentBoundary
      resetKey={0}
      fallback={<HomeLoadFailed />}
      onCatch={(error, componentStack) => {
        console.error("[home] Home threw in render — contained", error);
        reportContainedRenderCrash(error, componentStack);
      }}
    >
      <HomeScreen />
    </ContainmentBoundary>
  );
}

function HomeLoadFailed() {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [reloading, setReloading] = useState(false);
  const retry = () => {
    if (reloading) return;
    setReloading(true);
    void reloadDeliberately(() =>
      reloadAppAsync("Home hit a server error and the scholar tapped Try again"),
    ).catch((error) => {
      console.warn("Couldn't reload Rabbithole:", error);
      setReloading(false);
    });
  };
  return (
    <View style={styles.center}>
      <EmptyState
        size="lg"
        title="Home didn't load"
        hint="Something went wrong on our end. Your work is saved."
        cta={{
          label: reloading ? "Trying again…" : "Try again",
          onPress: retry,
          primary: true,
          disabled: reloading,
        }}
      />
    </View>
  );
}

// Home routes on WHO is signed in before mounting anything. ScholarHome's
// queries are learner-only (`asLearner: true`, `requireActiveLearnerInstitution`)
// and throw "A learner membership is required" for a staff account — which is
// exactly what the dev autologin / dev-login button pointed at the seeded
// teacher produced (TRA-316). A non-learner gets a plain landing instead; the
// header's AccountMenu (sign out) and deep links (`native:goto /session/<id>`)
// keep working from there.
function HomeScreen() {
  const { isAuthenticated } = useConvexAuth();
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const me = useQuery(api.users.currentUser, isAuthenticated ? {} : "skip");
  const memberships = useQuery(
    api.memberships.myMemberships,
    isAuthenticated ? {} : "skip",
  );
  const isLearner = hasLearnerContext({ me, memberships });
  if (!isAuthenticated || isLearner === undefined) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.violet} />
      </View>
    );
  }
  if (!isLearner) return <StaffLanding name={me?.name} role={me?.role} />;
  return <ScholarHome />;
}

function StaffLanding({
  name,
  role,
}: {
  name?: string | null;
  role?: string | null;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const roleLabel = role
    ? role.replace(/_/g, " ").replace(/^\w/, (ch) => ch.toUpperCase())
    : null;
  return (
    <View style={styles.staffLanding}>
      <Text style={styles.staffLandingTitle}>
        Signed in as {name ?? "a staff member"}
      </Text>
      {roleLabel ? (
        <View style={styles.staffLandingChip}>
          <Text style={styles.staffLandingChipText}>{roleLabel}</Text>
        </View>
      ) : null}
      <Text style={styles.staffLandingBody}>
        Rabbithole on iPad is the scholar app. Teacher tools live on the web.
      </Text>
    </View>
  );
}

function ScholarHome() {
  const { isAuthenticated } = useConvexAuth();
  const convex = useConvex();
  const router = useRouter();
  const W = Dimensions.get("window").width;
  const EARTH_R = W * 1.95;
  const EARTH_CY = EARTH_R + 2;
  const ATMO = W * 0.8; // distance over which gray→blue→black fades
  const ATMO_R = EARTH_R + ATMO;
  const EARTH_FRAC = EARTH_R / ATMO_R;
  const SKY_EXTRA = 900; // overscan above the screen so descending never reveals bg
  const [view, setView] = useState<SessionsView>("active");
  // The "I wonder…" box on Scholar's Prep, which the quiet-day "Start a Quest"
  // button opens (TRA-677). A tap from another tab switches to Prep first, so the
  // focus waits for the tab (wonderBoxFocusPending).
  const wonderBoxRef = useRef<WonderBoxHandle>(null);
  const [wonderBoxFocusPending, setWonderBoxFocusPending] = useState(false);
  // WHICH page is refreshing, not merely whether one is. Every mounted pager
  // page renders its own RefreshControl, so a bare boolean handed a second
  // page a `refreshing` it never initiated: iOS then had no pull gesture to
  // retract and the spinner stuck forever (reported after pull-to-refresh plus
  // fast tab swipes). Owning it by page key makes that unrepresentable.
  // This is STATE, not a ref, because the RefreshControls render off it — a ref
  // can change without re-rendering, which would leave the native control
  // showing a stale value.
  const [refreshOwner, setRefreshOwner] = useState<string | null>(null);
  // Re-entrancy guard only. A ref because it must be read and set
  // synchronously within one refresh, where a state value would be stale.
  const refreshInFlightRef = useRef(false);
  // Bumped on every pull-to-refresh. The Math tab's card boundaries key on it,
  // so a card that crashed in render remounts (and resubscribes) on the pull.
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const skyProgress = useSharedValue(0);
  // SIGNED scroll displacement (-contentOffset.y): positive past the top
  // (pull-down overscroll), negative scrolled into the list. The foreground
  // moves at exactly this (iOS-standard rubber-band velocity, no extra
  // transform); the earth/space background trails it at `bgParallax`× for
  // depth — CONTINUOUSLY through zero, so scrolling into the list eases the
  // horizon up instead of hard-stopping at dy=0, and the bottom bounce flows
  // through the same motion.
  const pullShift = useSharedValue(0);
  // 0→1 during the commit animation only — drives the earth's final descend
  // (`travel` px) as the app hands off to the Sky.
  const commitShift = useSharedValue(0);
  // The pull displacement captured at the commit instant. After commit the
  // native spring still snaps the list back to 0; the content layer adds back
  // (commitHold − live displacement) so the cards FREEZE where the finger
  // released and fade into the sky instead of visibly bouncing back.
  const commitHold = useSharedValue(0);
  // Once a pull commits to the sky, the native spring snapping the overscroll
  // back must NOT keep writing skyProgress — this flag freezes the scroll
  // handler so the commit animation to 1 wins.
  const committed = useSharedValue(false);
  // Whether a finger is currently dragging the list (begin/end drag), used to
  // gate the threshold haptic and momentum-commit.
  const isDragging = useSharedValue(false);
  // Fires the "you can release now" haptic once per drag when progress first
  // crosses commitProgress; reset on each begin-drag.
  const crossedThreshold = useSharedValue(false);
  // JS-side guard so openSky can't double-fire (endDrag + momentum both scheduling).
  const openedRef = useRef(false);
  const bounces = useTuningValue("bounces");
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const minuteNow = Math.floor(nowMs / 60_000) * 60_000;
  // Every query fed by minuteNow goes through useSmoothedQuery: a plain
  // useQuery drops to `undefined` for one round-trip whenever the bucket
  // changes, and the `plate === undefined` spinner gate below would then
  // unmount the whole Home once a minute — snapping any open dialog shut and
  // wiping its text (scholar bug reports, 2026-09-22).
  const plate = useSmoothedQuery(
    api.scholarPlate.activeForMe,
    isAuthenticated
      ? { includeWebActivities: true, now: minuteNow }
      : "skip",
  );
  // Sky reveal — the horizon backdrop + pull-to-Sky gesture — is scoped to the
  // Quests tab (`skyRevealActive`, computed once the active tab is known,
  // below). The Sky is the kid's own record (TRA-699) and opens for every
  // scholar; an empty one says how a first star arrives. These are the gesture
  // worklets' bridge to that scope; the effect that syncs them lives next to
  // `skyRevealActive`'s definition.
  const skyRevealActiveRef = useRef(false);
  const mapUnlockedSV = useSharedValue(false);
  const currentFocus = useSmoothedQuery(
    api.assignments.currentClassFocusForMe,
    isAuthenticated ? { asLearner: true, now: minuteNow } : "skip",
  );
  // `now` lets a reopened session fall back into Archived when its reopen day
  // ends (sessions.finishedForScholar → isReopenLive).
  const archived = useSmoothedQuery(
    api.sessions.finishedForScholar,
    isAuthenticated
      ? { includeWebActivities: true, asLearner: true, now: minuteNow }
      : "skip",
  );
  // Room Layer — a teacher's live cue for this scholar's own screens (see
  // convex/roomCues.ts). Native is scholar-only (no teacher remote-view), so
  // the only gate needed is auth.
  const roomCues = useActiveRoomCues(isAuthenticated);
  const prepBlock = useQuery(
    api.metaChat.myPrepTimeBlock,
    isAuthenticated ? {} : "skip",
  );
  const serverDayRaw = useQuery(
    api.institutions.currentDayForScholar,
    isAuthenticated ? {} : "skip",
  );
  const institutionDay = useInstitutionDay(serverDayRaw);
  const refreshHome = useCallback(async (owner: string) => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setRefreshOwner(owner);
    setRefreshGeneration((g) => g + 1);
    // Convex queries are live subscriptions. A refresh updates the only
    // client-owned input and waits until those subscriptions are synced.
    setNowMs(Date.now());
    try {
      await Promise.all([
        waitForHomeSync(convex),
        new Promise<void>((resolve) => setTimeout(resolve, HOME_REFRESH_FEEDBACK_MS)),
      ]);
    } catch (error) {
      console.warn("Failed to refresh Home:", error);
      // A stopped Convex socket never comes back on its own, so waiting would
      // be a dead end; a reload starts a fresh connection. Really offline, the
      // reconnect is automatic and the alert below is true.
      if (await connectionLooksStuck(convex, () => convexServerReachable(convex.url))) {
        try {
          await reloadDeliberately(() =>
            reloadAppAsync("Home refresh found the server connection stuck"),
          );
          return;
        } catch (reloadError) {
          console.warn("Couldn't reload Rabbithole:", reloadError);
        }
      }
      // It reconnected while the check waited, so Home is updating.
      if (convex.connectionState().isWebSocketConnected) return;
      Alert.alert(
        "Can't refresh Home",
        "Check your connection. Home will update automatically when you're back online.",
      );
    } finally {
      requestAnimationFrame(() => {
        setRefreshOwner(null);
        refreshInFlightRef.current = false;
      });
    }
  }, [convex]);

  // ── Tab row (Now · subjects · Scholar’s Prep · Apps · Quests) ──
  // Shared by both values of the Active / Archived filter: the tab picks which
  // work, the filter picks whether it is in progress or archived, so flipping
  // the filter keeps the scholar on their tab (review/home-finished-filter.html).
  const [activeTab, setActiveTab] = useState("now");
  // Per-tab persistence: each tab the scholar has visited keeps its OWN list
  // mounted (just hidden via display:none when inactive), so every tab's Convex
  // subscriptions — e.g. the Math playlist's standing → domains → playlist
  // cascade — stay warm and repeat visits paint instantly with no flash. Lazy:
  // a tab isn't mounted until first opened, so unused tabs never pay for it.
  const [visitedTabs, setVisitedTabs] = useState<string[]>(["now"]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- records a newly selected tab so its subscription remains mounted on later visits.
    setVisitedTabs((prev) =>
      prev.includes(activeTab) ? prev : [...prev, activeTab],
    );
  }, [activeTab]);

  // Institution day. The Honolulu fallback only keeps the birthday check valid
  // before the day query resolves: the day-scoped reads below answer for the
  // key they are sent, so they wait for `institutionDay` (as web does).
  const institutionDayKey =
    institutionDay?.dayKey ??
    dayKeyForTimezone(nowMs, serverDayRaw?.timeZone ?? "Pacific/Honolulu");
  const institutionTimeZone =
    institutionDay?.timeZone ?? serverDayRaw?.timeZone ?? "Pacific/Honolulu";

  // The signed-in scholar (for the birthday derivation). currentUser already
  // returns the full profile incl. dateOfBirth; the home fetches it only for
  // the wordless birthday confetti — derived on-client, no new round-trip.
  const me = useQuery(api.users.currentUser, isAuthenticated ? {} : "skip");
  const isOwnBirthday = isBirthdayOnDayKey(me?.dateOfBirth, institutionDayKey);
  // The banner waits for the resolved institution day, so it never answers for
  // the fallback zone above. Greeting only: no DOB or age reaches the render.
  const birthdayAcknowledgement = institutionDay
    ? scholarBirthdayAcknowledgement(
        me?.name ?? me?.username ?? null,
        me?.dateOfBirth,
        institutionDay.dayKey,
      )
    : null;

  // Bell-schedule block query (context strip: "Right now: Math Workshop · until 9:40").
  const blockResult = useQuery(
    api.masterSchedule.currentBlockForSelf,
    isAuthenticated && institutionDay ? { dayKey: institutionDay.dayKey } : "skip",
  );
  // TODAY's planned entries (non-startable ghost cards in Now tab, invariant 1).
  const plannedTodayResult = useQuery(
    api.assignments.todayScheduleForSelf,
    isAuthenticated && institutionDay ? { dayKey: institutionDay.dayKey, includeWebActivities: true } : "skip",
  );

  // Derive the current bell-schedule block from server data + 30s tick.
  const currentBlock =
    blockResult && blockResult.blocks.length > 0
      ? pickCurrentBlock(blockResult.blocks, nowMs, blockResult.timeZone)
      : null;
  const isWithinSchoolHours = blockResult
    ? isWithinScheduleWindow(blockResult.blocks, nowMs, blockResult.timeZone)
    : false;
  const isPrepTime =
    currentBlock?.kind === "prep" ||
    isWithinPrepTime(prepBlock ?? null, nowMs);
  // Planned today entries (setAt=null, startsAt today, invariant 1: no CTA).
  const plannedToday = plannedTodayResult?.entries ?? [];
  // Effective timezone for planned-time display.
  const plannedTimeZone =
    plannedTodayResult?.timeZone ?? blockResult?.timeZone ?? institutionTimeZone;

  const rows = useMemo(() => (plate?.rows ?? []) as PlateRow[], [plate?.rows]);
  // The Convex-inferred type of this field doesn't structurally match the local
  // OnboardingPin, hence the assertion — which has to sit BEFORE the harness
  // fallback, not around it, or the `??` reads as always-nullish.
  const platePin = plate?.onboarding as OnboardingPin | null | undefined;
  const onboarding: OnboardingPin | null =
    platePin ?? (FORCE_ALL_HOME_CARDS ? DEMO_ONBOARDING_PIN : null);
  const firstFocus = pickLiveFocus(currentFocus);
  const liveFocus: PlateClassFocus = firstFocus
    ? {
        unitId: firstFocus.unitId ? String(firstFocus.unitId) : null,
        label:
          firstFocus.activityTitle ??
          firstFocus.lessonTitle ??
          firstFocus.unitTitle ??
          null,
        // "The turn, not the bell" — when (+ in what timezone) this class
        // focus wraps, so the plate's class-focus card can render a soft
        // local time instead of a bare "paused until then".
        // Block end vs. a teacher-given lifetime — only a block end is
        // the room's clock (shared/roomTurn.ts).
        ...roomClockForFocus(firstFocus),
        timeZone: firstFocus.timeZone,
      }
    : null;
  // H1 (review/ftue-audit): before the first Welcome beat is done, gate the
  // "new exploration" actions — Propose a Quest, the "Start with your own
  // question" empty card, and Suggested Quests — so a zero-history scholar
  // finishes one beat of Welcome before authoring/exploring. Mirrors web
  // ScholarPlate's `welcomeGate` (vendor/shared/classFocus). A live class focus
  // used to gate these too; that hard gate is gone.
  const welcomeGate = isWelcomeGated(onboarding);
  const newQuestLocked = welcomeGate;
  // The scholar's proposals and the Quests approved from them (TRA-695): the
  // head of Your Quests on the Quests tab, drawn as the one row. Contained, so
  // an older server or a failed read only leaves them out. Their units leave
  // the tab's older Quest rows, so no Quest shows twice.
  const { data: questProposals } = useContainedQuery(
    api.questProposals.forSelf,
    newQuestLocked ? "skip" : {},
  );
  // Each proposal's unit, and the chat it was proposed from (a kid's own chat,
  // which the older lists would show as a Quest of its own).
  const proposalCovered = questProposals
    ? proposalCoverage(questProposals)
    : null;
  const hasQuestProposals =
    !!questProposals &&
    proposalRowCount(questProposals) > 0;
  // The quiet-day empty state's "Start a Quest" button takes the scholar to the
  // "I wonder…" box, which lives on Scholar's Prep.
  const openWonderBox = () => {
    if (newQuestLocked) return;
    Haptics.selectionAsync();
    if (activeTab === "prep" && wonderBoxRef.current) {
      wonderBoxRef.current.focus();
      return;
    }
    setActiveTab("prep");
    setWonderBoxFocusPending(true);
  };
  usePrewarmSessions(
    rows.map((r) => r.sessionId).filter((x): x is Id<"sessions"> => !!x),
  );

  // Derive tabs ONCE from the plate's subject tabs + active AND archived rows
  // together, so flipping the Active / Archived filter never adds or removes a
  // tab under the scholar's finger. The "Apps" tab shows when ≥1 app exists: a
  // launcher tile, or an app the scholar built (active or archived). The
  // launcher grid renders on that tab exclusively.
  const scholarApps = useSmoothedQuery(
    api.scholarApps.listForLauncher,
    isAuthenticated ? { now: minuteNow } : "skip",
  );
  const hasApps =
    (scholarApps?.length ?? 0) > 0 ||
    rows.some((row) => row.isApp === true) ||
    (archived ?? []).some((row) => row.isApp === true);
  const { tabs } = useMemo(() => {
    if (!plate) return { tabs: [] as ScholarHomeTab[], hasOther: false };
    return deriveHomeTabs({
      subjectTabs: plate.subjectTabs ?? [],
      rows: [...rows, ...(archived ?? [])],
      hasApps,
    });
  }, [plate, rows, archived, hasApps]);

  // A closure and a live block are mutually exclusive, so the harness forces
  // the BLOCK (the far more common state, and the one that carries a section
  // heading). To exercise the no-school branch instead, flip this to
  // `FORCE_ALL_HOME_CARDS ? { label: "Kūhiō Day" } : null`.
  const closure = blockResult?.closure ?? null;
  // A field trip today for one of the scholar's groups (TRA-601); the blocks
  // it covers come back without it.
  const trip = blockResult?.trip ?? null;
  // The live timetable block. It is a section HEADING over the work happening
  // inside that block — never a free-floating line. Its label is the heading
  // ("MATH WORKSHOP"); the rest of the old one-line strip is its detail.
  //
  // A closure and a live block are mutually exclusive in real data (blocks come
  // back empty on a no-school day), so the closure wins outright. That is also
  // what stops FORCE_ALL_HOME_CARDS from rendering the contradiction.
  const blockContext: { label: string; detail: string | null } | null = closure
    ? null
    : currentBlock
      ? {
          label: currentBlock.label,
          detail:
            [
              `until ${currentBlock.endLocal}`,
              currentBlock.teacherName ? `with ${currentBlock.teacherName}` : null,
            ]
              .filter(Boolean)
              .join(" · ") || null,
        }
      : FORCE_ALL_HOME_CARDS
        ? { label: "Math Workshop", detail: "until 9:40 · with Ms. Rivera" }
        : null;

  // If the active tab vanished from the derived set (e.g. a subject disappears
  // mid-day), fall back to "now" for THIS render. This derive is the whole fix:
  // it prevents the one-frame blank on a now-invalid tab. The only remaining
  // reader of the raw `activeTab` is the visited-tabs bookkeeping above, which
  // is harmless — `renderableTabs` filters `visitedTabs` through `validTabKeys`,
  // so a stale entry never mounts anything. Nothing user-visible reads it, so a
  // tab that comes back returns the scholar to it rather than having been
  // rewritten to "now" behind their back.
  const validTabKeys = useMemo(
    () => new Set<string>(["now", ...tabs.map((t) => t.key)]),
    [tabs],
  );
  const effectiveActiveTab = validTabKeys.has(activeTab) ? activeTab : "now";
  // "Start a Quest" asked for the box from another tab: focus it once
  // the Prep page has paged in (its box mounts with the page).
  useEffect(() => {
    if (!wonderBoxFocusPending || effectiveActiveTab !== "prep") return;
    const timer = setTimeout(() => {
      wonderBoxRef.current?.focus();
      setWonderBoxFocusPending(false);
    }, 350);
    return () => clearTimeout(timer);
  }, [wonderBoxFocusPending, effectiveActiveTab]);
  // No "retract on tab change" effect is needed, and deliberately so. A page
  // that did not start the refresh renders `refreshing={false}` (below), so it
  // can never inherit a spinner it does not own — which was the actual bug.
  // The OWNER page keeping its spinner while the scholar swipes away and back
  // is correct: the sync really is still running, and forcing it to retract
  // would lie about that.
  // Which tabs to keep mounted: every visited-and-still-valid tab, plus the
  // active one (added even before the visited-effect runs, so it never blanks).
  const renderableTabs = useMemo(() => {
    const set = new Set<string>(visitedTabs.filter((t) => validTabKeys.has(t)));
    set.add(effectiveActiveTab);
    return [...set];
  }, [visitedTabs, validTabKeys, effectiveActiveTab]);

  // ── Tab pager (horizontal swipe between tabs) ────────────────────────────
  // The tab CONTENT is a react-native-pager-view, not a display:none stack, so
  // a horizontal swipe pages between tabs. pager-view is a NATIVE
  // horizontally-paging scroll view, so iOS arbitrates the swipe axes itself:
  // the screen's two vertical gestures — the Earth→Sky top-overscroll handler
  // and pull-to-refresh, both driven by the inner AnimatedSectionList — keep
  // working with NO Gesture.Pan / activeOffsetX / failOffsetY wiring. A
  // hand-rolled Reanimated/RNGH pager would have to referee those axes by
  // hand; letting the native pager do it is the whole reason for the dependency.
  //
  // The pages are the FULL ordered tab list (homeTabPageKeys) — a pager needs
  // every index between 0 and the target to exist, and `renderableTabs` is a
  // Set in VISIT order, not tab order — so page index and tab order agree,
  // exactly like `validTabKeys` is built.
  const pagerRef = useRef<PagerView>(null);
  const pageKeys = useMemo(() => homeTabPageKeys(tabs), [tabs]);
  const activePageIndex = homeTabIndexForKey(pageKeys, effectiveActiveTab);
  // What the pager last reported as its page. The down-sync effect below skips
  // a setPage when the pager already sits on the target, so a swipe's
  // onPageSelected → setActiveTab → effect can't bounce a second setPage back
  // and fight the finger. It also lets the pager FOLLOW effectiveActiveTab when
  // the tab list reshapes (a subject vanishing mid-day) instead of stranding
  // the scholar on a now-stale index.
  const currentPageRef = useRef(activePageIndex);
  useEffect(() => {
    if (currentPageRef.current === activePageIndex) return;
    currentPageRef.current = activePageIndex;
    pagerRef.current?.setPage(activePageIndex);
  }, [activePageIndex]);

  // Sky reveal (horizon backdrop + pull-to-Sky gesture) is scoped to the Quests
  // tab. The Tree map has its own affordance on the Math tab (the "View your
  // frontier" card), and no other tab shows the horizon.
  // Archived lists are plain lists — no horizon, no pull-to-Sky.
  const skyRevealActive = view === "active" && effectiveActiveTab === "quests";
  useEffect(() => {
    skyRevealActiveRef.current = skyRevealActive;
    mapUnlockedSV.set(skyRevealActive);
    if (!skyRevealActive) {
      // Relock hardening. This fires whenever the Quests tab stops being active
      // (its list now stays MOUNTED but display:none rather than unmounting), so
      // HARD-reset the sky shared values — not withTiming — so a fast tab
      // re-entry can never reveal a residual faded/shifted horizon mid-animation.
      openedRef.current = false;
      committed.set(false);
      isDragging.set(false);
      crossedThreshold.set(false);
      commitHold.set(0);
      commitShift.set(0);
      skyProgress.set(0);
      // Keep a real scroll-into-list offset (negative) so returning while
      // scrolled keeps the horizon tucked; clear any positive overscroll so the
      // peek returns to rest instead of a stale shifted position.
      pullShift.set((v) => Math.min(0, v));
    }
  }, [
    skyRevealActive,
    mapUnlockedSV,
    committed,
    isDragging,
    crossedThreshold,
    commitHold,
    commitShift,
    skyProgress,
    pullShift,
  ]);

  // Homework: every live, unfinished homework item from every teacher, by
  // school week (vendored shared/homeworkList.ts, TRA-581). Never hidden or
  // folded. A subject tab lists its own slice (yourListRowsForTab). Closures
  // only shape the due phrase ("due this week"). Open-until work is its own
  // section, Open from class, above Homework (TRA-724). Web twin:
  // app/scholar/page.tsx.
  const weekClosures = serverDayRaw?.closures;
  const yourListFor = (tab: string) =>
    buildYourList(yourListRowsForTab(rows, tab, nowMs), {
      nowMs,
      timeZone: institutionTimeZone,
    });

  // Fix A: loading guard — only apply digest when both relevant queries have
  // resolved. Before they resolve, treat as not-quiet to avoid flashing the
  // "nothing scheduled" state on cold launch.
  const nowDataLoaded =
    currentFocus !== undefined &&
    plannedTodayResult !== undefined &&
    blockResult !== undefined &&
    prepBlock !== undefined;


  // Fix A: use buildNowDigest to derive isQuiet and the live focus / upcoming
  // planned item lists. Pass playlist:null — practice lives under Math and
  // does not gate the quiet state.
  const { sections: nowSections, isQuiet: digestIsQuiet } = buildNowDigest({
    focusEntries: nowDataLoaded ? (currentFocus ?? []) : [],
    plannedToday: nowDataLoaded ? plannedToday : [],
    playlist: null,
    nowMs,
  });
  // Live focus items for the Now tab header digest (currently-active only,
  // filtered by buildNowDigest to setAt <= nowMs && endsAt > nowMs).
  // For native rendering, match these back to the corresponding PlateRow entries
  // so we can reuse PlateCard (which already handles web-activity, start, lock, etc.).
  const nowFocusItems = (nowSections.find((s) => s.key === "focus") as
    | { key: "focus"; items: NonNullable<typeof currentFocus> }
    | undefined)?.items ?? [];
  const liveFocusRows = prioritizeFocusedUnit(
    matchRowsToFocusOrder(
      nowFocusItems,
      // A sent app lives under Apps (scholarPlate.ts appSent).
      rows.filter((row) => row.origin === "classFocus" && row.appSent !== true),
    ),
    liveFocus,
  );
  const liveFocusItems = groupPlateRows(liveFocusRows);
  // Pushes are rows at the top of the class section; a live push alone is
  // enough to show it.
  const livePushes = useLivePushes(true);
  // An open-until give (a link, an app, a file given "Open until Fri") is not
  // class-now work: it sits under Open from class with the unit activities
  // given the same way (TRA-724). Web twin: app/scholar/page.tsx.
  const classPushes = livePushes.filter((push) => push.openUntil == null);
  const openUntilPushes = livePushes.filter((push) => push.openUntil != null);
  // Upcoming planned items (startsAt >= nowMs), filtered by buildNowDigest.
  const nowPlannedItems = (nowSections.find((s) => s.key === "planned") as
    | { key: "planned"; items: typeof plannedToday }
    | undefined)?.items ?? [];
  const isQuiet = nowDataLoaded && digestIsQuiet;
  // A clear Now tab does NOT mean the scholar has nothing to do: independent
  // Quests live on their own tab and are deliberately excluded from "now". The
  // empty state has to know, or it tells a scholar with three open Quests that
  // "nothing is open" and points them at starting a fourth.
  const hasQuestsWaiting = filterRowsForTab(rows, "quests").length > 0;
  // "Pick up where you left off": open class work the class section above
  // isn't showing, below Coming up, at any time of day.
  // It replaced the All tab and the quiet-day "Open work" block. Web twin:
  // app/scholar/page.tsx.
  const pickUpItems = nowDataLoaded
    ? groupPlateRows(pickUpRows(rows, liveFocusRows, nowMs))
    : [];

  const buildSectionsFor = (tab: string) => {
    const meta = sectionMeta(colors);
    const isNowTab = tab === "now";
    const isQuestTab = tab === "quests";
    const tabRows = filterRowsForTab(rows, tab);
    // Apps: the scholar's own builds, whatever their origin, as ONE section
    // under the launcher grid (rendered in the list header), with the same
    // rows every other tab uses. No builds → no section, so no heading.
    if (tab === "apps") {
      if (tabRows.length === 0) return [];
      return [
        {
          origin: "is" as const,
          ...meta.is,
          heading: HOME_ARCHIVE_COPY.appsYouBuilt,
          tint: colors.charcoalMuted,
          countText: null,
          data: groupPlateRows(tabRows),
        },
      ];
    }
    // Homework (and open-until work) lives in Homework only, never in a
    // plate section on any tab. Web twin: ScholarPlate's assigned-tab filter.
    const effectiveRows = tabRows.filter((row) => !onYourList(row, nowMs));
    return ORDER.map((origin) => {
      if (isQuestTab && origin !== "is") return null;
      if (!isQuestTab && origin === "is") return null;
      // Now renders every section in its ListHeader (class work, Homework,
      // Coming up, Pick up where you left off), so its body is empty.
      if (isNowTab) return null;
      const sectionRows = effectiveRows.filter(
        (r) =>
          r.origin === origin &&
          // A proposed Quest is drawn by its proposal row, never twice.
          !(
            origin === "is" &&
            proposalCovered &&
            ((r.unitId && proposalCovered.unitIds.has(String(r.unitId))) ||
              (r.sessionId && proposalCovered.sessionIds.has(String(r.sessionId))))
          ),
      );
      const hiddenIs =
        origin === "is" ? effectiveRows.filter((r) => r.origin === "is").length - sectionRows.length : 0;
      const isTotalCount = Math.max(0, (plate?.isTotalCount ?? 0) - hiddenIs);
      // Class work carries no count, like Homework (web parity:
      // ScholarPlate's PlateSection).
      const countText =
        origin === "classFocus"
          ? null
          : isTotalCount > 0
            ? `${isTotalCount} in progress`
            : null;
      return {
        origin,
        ...meta[origin],
        ...(origin === "classFocus"
          ? { heading: focusSectionLabel(isWithinSchoolHours) }
          : {}),
        countText: countText || null,
        data: (() => {
          const base =
            origin === "classFocus"
              ? prioritizeFocusedUnit(sectionRows, liveFocus)
              : sectionRows;
          if (origin !== "is") return groupPlateRows(base);
          // Your Quests: the proposal rows first (approved, then waiting),
          // then the older Quest rows; the empty line only when both are
          // empty.
          if (hasQuestProposals) {
            return [
              { kind: "quest-proposals" } as const,
              ...groupPlateRows(base),
            ] satisfies SectionRow[];
          }
          return base.length === 0
            ? ([{ kind: "quest-empty" }] satisfies SectionRow[])
            : groupPlateRows(base);
        })(),
      };
    })
      .filter((s): s is NonNullable<typeof s> => s !== null && s.data.length > 0);
  };
  // ONE motion model, both layers: the foreground's displacement `fgDy` is the
  // native rubber-band while free, and — once a pull commits — continues from
  // the held release point by `travel` px (commitShift 0→1) as the cards fade
  // into the sky. The background is ALWAYS `bgParallax × fgDy` (+ skyPeek), so
  // the depth ratio holds through the commit animation instead of the two
  // layers decoupling. The fgDy expression is INLINED in each worklet below —
  // a shared helper function in the component body gets memo-wrapped by React
  // Compiler and breaks Reanimated's workletization (the background silently
  // stops animating). Keep the two copies in sync.
  //
  // Foreground = the list itself. While free it moves at exactly the native
  // rubber-band velocity (no extra transform). After a commit the native
  // spring removes `pullShift` px, so add back (fgDy − pullShift) to keep the
  // cards on the fgDy path (no phantom bounce-back).
  const contentLayerStyle = useAnimatedStyle(() => {
    const fgDy = committed.get()
      ? commitHold.get() + commitShift.get() * tuning.travel.get()
      : pullShift.get(); // signed: + past the top, − scrolled into the list
    return {
      transform: [
        {
          translateY: committed.get()
            ? Math.max(0, fgDy - Math.max(0, pullShift.get()))
            : 0,
        },
      ],
      opacity: 1 - skyProgress.get() * tuning.contentFade.get(),
    };
  });
  // Background = earth/space trailing at `bgParallax`× fgDy — continuously
  // through dy=0 (scrolling into the list eases the horizon up). `skyPeek`
  // offsets it at rest (may be negative to tuck the horizon up).
  const earthStyle = useAnimatedStyle(() => {
    const fgDy = committed.get()
      ? commitHold.get() + commitShift.get() * tuning.travel.get()
      : pullShift.get();
    return {
      transform: [
        { translateY: tuning.skyPeek.get() + fgDy * tuning.bgParallax.get() },
      ],
    };
  });
  const starsStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, skyProgress.get() * 1.4 - 0.1),
  }));
  const hubStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, skyProgress.get() - 0.45),
    transform: [{ translateY: (1 - skyProgress.get()) * -24 }],
  }));
  // Rest-state hint on the Quests peek — fades out the instant the pull starts.
  const skyHintStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - skyProgress.get() * 4),
  }));
  const openSky = useCallback(() => {
    // Guard against a double-fire (endDrag + momentum both scheduling this).
    if (openedRef.current) return;
    // Sky reveal is Quests-tab + sky-map only (belt-and-suspenders with the
    // worklet commit gate below and the /sky route guard).
    if (!skyRevealActiveRef.current) return;
    openedRef.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/sky");
  }, [router]);
  // Dev-only calibration log — the iOS velocity sign/scale needs live checking
  // (I can't run the app); this prints the raw values so they can be dialed in.
  const logGesture = useCallback((overscrollPx: number, rawVelocityY: number) => {
    console.log("[sky-gesture]", { overscroll: overscrollPx, rawVelocityY });
  }, []);
  // Snap back to Earth whenever the home regains focus (returning from the sky),
  // and clear the commit/overscroll/open guards so the next pull starts fresh.
  useFocusEffect(
    useCallback(() => {
      openedRef.current = false;
      committed.set(false);
      // NOTE: pullShift is deliberately NOT reset here — it already holds the
      // list's real displacement (home can regain focus while scrolled
      // mid-list, e.g. returning from a session; zeroing it would snap the
      // horizon until the next scroll event).
      commitHold.set(0);
      commitShift.set(withTiming(0, { duration: 260 }));
      skyProgress.set(withTiming(0, { duration: 260 }));
    }, [committed, commitHold, commitShift, skyProgress]),
  );
  // Re-check the Prep Time window immediately on focus (don't wait for the tick).
  useFocusEffect(
    useCallback(() => {
      setNowMs(Date.now());
    }, []),
  );
  // Drive the sky from the list's native top-overscroll. iOS's rubber-band
  // already applies friction to finger→offset; `resistance` is an extra exponent
  // on top of that (default 1.0 = none). All thresholds are live tuning values.
  const skyScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      const shift = -e.contentOffset.y; // signed: + past top, − into the list
      const os = Math.max(0, shift);
      pullShift.set(shift);
      if (committed.get()) return;
      const p = Math.min(
        1,
        Math.pow(os / tuning.overscrollDistance.get(), tuning.resistance.get()),
      );
      // Off the Quests tab no sky layers are rendered, so the pull must not
      // fade the cards toward a backdrop that isn't there (and no haptic).
      skyProgress.set(mapUnlockedSV.get() ? p : 0);
      // Threshold haptic: once per drag, when progress first crosses the commit
      // line upward — a "you can release now" tick (replaces the removed text).
      if (
        mapUnlockedSV.get() &&
        tuning.commitHaptic.get() &&
        isDragging.get() &&
        !crossedThreshold.get() &&
        p >= tuning.commitProgress.get()
      ) {
        crossedThreshold.set(true);
        runOnJS(Haptics.selectionAsync)();
      }
      // Momentum commit (default off): a fling that coasts past the line commits
      // without a further drag. Gated on an unlocked map (f6).
      if (
        tuning.momentumCommit.get() &&
        mapUnlockedSV.get() &&
        !isDragging.get() &&
        p >= tuning.commitProgress.get()
      ) {
        committed.set(true);
        commitHold.set(os);
        skyProgress.set(withTiming(1, { duration: tuning.commitAnimMs.get() }));
        commitShift.set(withTiming(1, { duration: tuning.commitAnimMs.get() }));
        runOnJS(openSky)();
      }
    },
    onBeginDrag: () => {
      isDragging.set(true);
      crossedThreshold.set(false);
    },
    onEndDrag: (e) => {
      isDragging.set(false);
      const os = Math.max(0, -e.contentOffset.y);
      // iOS reports velocity.y in px/ms; normalize to px/s. Sign convention is
      // unverified (see logGesture), so gate on overscroll>30 (already past top →
      // any fast release there is a pull) and use the magnitude.
      const rawVelocityY = e.velocity?.y ?? 0;
      const pullVelocityPxPerSec = Math.abs(rawVelocityY) * 1000;
      if (__DEV__) runOnJS(logGesture)(os, rawVelocityY);
      if (committed.get()) return;
      if (
        mapUnlockedSV.get() &&
        (skyProgress.get() >= tuning.commitProgress.get() ||
          (os > 30 && pullVelocityPxPerSec >= tuning.commitVelocity.get()))
      ) {
        committed.set(true);
        commitHold.set(os);
        skyProgress.set(withTiming(1, { duration: tuning.commitAnimMs.get() }));
        commitShift.set(withTiming(1, { duration: tuning.commitAnimMs.get() }));
        runOnJS(openSky)();
      }
    },
    onMomentumEnd: (e) => {
      // The list has settled; sync to the actual offset (NOT a hard 0 — the
      // background tracks the signed displacement continuously).
      pullShift.set(-e.contentOffset.y);
    },
  });

  // The filter shows a count only where it matches the list: Archived lists
  // exactly filterArchivedRowsForTab for the current tab. Active has no count
  // — each tab's active list is assembled from several sources (Now's
  // homework hours, Prep's own sections, Apps' tiles), so no one number
  // matches what the scholar sees.
  const archivedCountForTab = archived
    ? filterArchivedRowsForTab(archived, effectiveActiveTab).length
    : null;

  // The Home nav bar: the Now·subject tabs live in the title (center), and
  // the Active⇄Archived filter is a compact button in the top-left. The tab
  // strip stays for both filter values; the plain title is only the fallback
  // before the tabs are derived.
  const header = (
    <Stack.Screen
      options={{
        headerTitleAlign: "center",
        headerLeft: () => (
          <SessionsTitleSwitcher
            variant="filter"
            view={view}
            onSelect={setView}
            activeCount={null}
            archivedCount={archivedCountForTab}
          />
        ),
        headerTitle: () =>
          tabs.length > 0 ? (
            <ScholarHomeTabs tabs={tabs} activeTab={effectiveActiveTab} onChange={setActiveTab} />
          ) : (
            <Text style={styles.headerTitleText}>
              {view === "archived" ? HOME_ARCHIVE_COPY.archivedFilter : "My Sessions"}
            </Text>
          ),
      }}
    />
  );

  // Room Layer chrome — a dismissible strip per live message/transition, plus
  // the full-screen rest overlay (a Modal, so it renders fine above either
  // branch below). See convex/roomCues.ts + components' doc comments.
  const roomCueChrome = (
    <>
      {roomCues.message && (
        <RoomCueBanner cue={roomCues.message} onDismiss={roomCues.dismiss} />
      )}
      {roomCues.transition && (
        <RoomCueBanner cue={roomCues.transition} onDismiss={roomCues.dismiss} />
      )}
      {roomCues.rest && <RestOverlay returnAt={roomCues.rest.returnAt} />}
    </>
  );

  if (!isAuthenticated || plate === undefined) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.violet} />
      </View>
    );
  }

  // The Archived value of the filter, for one tab: the archived rows that tab
  // lists (filterArchivedRowsForTab), as Archived cards. Its refresh owner is
  // keyed apart from the Active page's so the two never share a spinner.
  const renderArchivedTab = (tab: string) => {
    if (archived === undefined) {
      return (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.violet} />
        </View>
      );
    }
    const owner = `archived:${tab}`;
    return (
      <ArchivedSessions
        rows={filterArchivedRowsForTab(archived, tab)}
        refreshing={refreshOwner === owner}
        onRefresh={tab === effectiveActiveTab ? () => refreshHome(owner) : undefined}
      />
    );
  };

  const renderTabList = (tab: string) => {
    const isNowTab = tab === "now";
    const isQuestTab = tab === "quests";
    const isPrepTab = tab === "prep";
    const isMathTab = tab === "subject:math";
    const isAppsTab = tab === "apps";
    // ONE literal elevated Tree hero, passed by reference into the playlist's
    // loading boundary so the two real surfaces paint together in their final
    // order (caught-up/empty: hero first; actionable playlist: hero second).
    //
    // Every Math card sits behind its own MathCardBoundary: each reads Convex,
    // and a query that errors RETHROWS in render — with no boundary that is
    // RCTFatal -> abort() on the iPad (2026-09-22). One per card, so a broken
    // hero can't take the playlist with it.
    const mathTreeCardElevated = isMathTab && (
      <MathCardBoundary card="tree-elevated" resetKey={refreshGeneration}>
        <MapHomeCard map="tree" slot="elevated" />
      </MathCardBoundary>
    );
    // Same pattern for the completion/growth reveal and the check-in
    // accelerator — both self-contained (own their Convex reads/gating), so
    // there's nothing to thread beyond mounting them (mirrors mathTreeCardElevated).
    const mathCompletionCardElevated = isMathTab && (
      <MathCardBoundary card="completion" resetKey={refreshGeneration}>
        <MapCompletionCard />
      </MathCardBoundary>
    );
    const mathCheckInCardElevated = isMathTab && (
      <MathCardBoundary card="check-in" resetKey={refreshGeneration}>
        <CheckInHomeCard />
      </MathCardBoundary>
    );
    // Sky treatment (horizon backdrop + pull gesture + top peek padding) is
    // Quests-tab ONLY; every other tab renders as a plain list on the light
    // surface.
    const questSkyEnabled = isQuestTab;
    const tabSections = buildSectionsFor(tab);
    const tabYourList = yourListFor(tab);
    const tabHomeworkWeek = tabYourList.homework;
    const tabOpenFromClass = tabYourList.openFromClass;
    // Pushes are on the Now tab only, as in the class section.
    const tabOpenUntilPushes = isNowTab ? openUntilPushes : [];
    const openFromClassSection =
      tabOpenFromClass.isEmpty && tabOpenUntilPushes.length === 0 ? null : (
        <HomeworkSectionNative
          heading={OPEN_FROM_CLASS_HEADING}
          week={tabOpenFromClass}
          closures={weekClosures}
          nowMs={nowMs}
          timeZone={institutionTimeZone}
        >
          <PushRows
            pushes={tabOpenUntilPushes}
            timeZone={institutionTimeZone}
            nowMs={nowMs}
          />
        </HomeworkSectionNative>
      );
    const isSubjectTab = !isNowTab && !isPrepTab && !isAppsTab && !isQuestTab;
    const list = (
      <AnimatedSectionList
        style={styles.listFrame}
        contentInsetAdjustmentBehavior="automatic"
        onScroll={questSkyEnabled ? skyScroll : undefined}
        scrollEventThrottle={16}
        bounces={bounces}
        alwaysBounceVertical={true}
        // The "I wonder…" box lives in this list: with the on-screen keyboard
        // up, the box's Ask and mic buttons must take the first tap rather
        // than spend it closing the keyboard (TRA-677).
        keyboardShouldPersistTaps="handled"
        refreshControl={
          questSkyEnabled || tab !== effectiveActiveTab ? undefined : (
            <RefreshControl
              accessibilityLabel="Refresh Home"
              refreshing={refreshOwner === tab}
              onRefresh={() => refreshHome(tab)}
              tintColor={colors.violet}
            />
          )
        }
        sections={tabSections}
        keyExtractor={sectionRowKey}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: 24 },
          // Shift the cards down on the Quests tab so the darkened sky
          // peek (with its resting stars) has room to breathe above them.
          questSkyEnabled && { paddingTop: 154 },
        ]}
        // The footer GROWS into whatever vertical slack is left so the
        // transparency line (its `marginTop: "auto"` child) can sit at the
        // bottom of the screen on short tabs. It is deliberately flexGrow, not
        // `marginTop: "auto"` on the whole footer: the Frontier card lives in
        // here too and is CONTENT — pushing it to the bottom of the viewport
        // tore it away from the cards it belongs under.
        ListFooterComponentStyle={styles.listFooter}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={
          // ONE gap stack. Every child below is either a self-gating card or a
          // `cond && <Card/>`, so an absent card contributes no gap. Do NOT
          // wrap these in per-card <View>s (see HOME_GAP).
          <View style={[styles.column, styles.stack]}>
            {/* The map card, elevated (f6/f14/f21). ONE card per map, whose
                state picks its heading and tone: the once-ever unlock
                ("SOMETHING NEW"), or today's movement ("TODAY"). The standing
                Tree doorway is the same card's quiet state, down in the footer
                — the two positions are mutually exclusive by construction (see
                shared/mapHomeCard.ts), so the scholar never sees two.

                Reveal states surface ONLY on home (Andy's ruling, 2026-07-15)
                — never in-session. Each self-gates, so the moment DEFERS rather
                than burns until the scholar next lands home.

                The SKY's once-ever "Your Sky is ready" reveal card is RETIRED
                (P5, review/story-quest-rationalization-plan.html d4, Andy
                2026-08-12): the Quests tab's invitation family carries the
                "something new" moment — the first story/seed invitation IS the
                reveal. Sky access is unchanged (the pull-to-Sky gesture +
                horizon hint), and /sky still consumes revealPending on first
                arrival. Only the TREE renders a MapHomeCard now, on Math. */}
            {onboarding ? <OnboardingPinCard pin={onboarding} /> : null}
            {birthdayAcknowledgement ? (
              <View style={styles.birthdayBanner}>
                <Text style={styles.birthdayBannerText}>
                  {birthdayAcknowledgement.bannerText}
                </Text>
              </View>
            ) : null}
            {/* Fix D: Context strip renders independently of tabs.length.
                Tab row is still hidden when tabs.length === 0, but the
                context strip should not be suppressed just because there
                are no subject tabs. */}
            {/* No-school day banner (holiday / break / staff-development
                day): parity with the web scholar home. Suppresses the
                "Right now" strip (blocks come back empty on a closure). */}
            {closure ? (
              <View style={styles.noSchoolBanner}>
                <Text style={styles.noSchoolTitle}>No school today</Text>
                <Text style={styles.noSchoolLabel}>{closure.label}</Text>
              </View>
            ) : null}
            {/* Field trip banner (TRA-601): parity with the web scholar home. */}
            {trip ? (
              <View style={styles.noSchoolBanner}>
                <Text style={styles.noSchoolTitle}>{FIELD_TRIP_TODAY}</Text>
                <Text style={styles.noSchoolLabel}>{fieldTripDetail(trip)}</Text>
              </View>
            ) : null}
            {/* The live block is a section HEADING over the work happening in
                it, never a floating line. On Now that work is the live-focus
                rows; on Math it is the playlist card, which owns the heading
                itself so the two gate together. Where the block has no work on
                this tab it simply doesn't render — a heading over nothing is
                the artifact we're removing. */}
            {/* Fix D: Now tab digest — live class focus hoisted to TOP
                (above planned ghost cards), matching the Q5 ladder in
                the spec §5.1 and web parity. Previously classFocus
                rendered in the SectionList body BELOW the header, which
                inverted the ladder. */}
            {isNowTab && isPrepTime && (
              <PrepEntryCard onOpen={() => setActiveTab("prep")} />
            )}
            {isNowTab && (liveFocusRows.length > 0 || classPushes.length > 0) && (
              <HomeSection
                label={focusSectionLabel(isWithinSchoolHours)}
                // The block's own name moves into the detail line, so the
                // heading is the one shared name ("In class now").
                detail={
                  isWithinSchoolHours && blockContext
                    ? [blockContext.label, blockContext.detail]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined
                }
              >
                {/* Pushes (an app, a resource, a link) come first, above
                    the activity rows. Web twin: PushRows. */}
                <PushRows
                  pushes={classPushes}
                  timeZone={institutionTimeZone}
                  nowMs={nowMs}
                />
                {liveFocusItems.map((item, index) => (
                  <PlateWorkItem
                    key={sectionRowKey(item, index)}
                    item={item}
                    liveFocus={liveFocus}
                    nowMs={nowMs}
                    timeZone={institutionTimeZone}
                    closures={weekClosures}
                  />
                ))}
              </HomeSection>
            )}
            {/* Now tab: planned ghost cards — upcoming only (startsAt ≥ nowMs,
                filtered by buildNowDigest). Invariant 1: no CTA. */}
            {isNowTab &&
              nowPlannedItems.map((entry) => (
                <PlannedTodayCard
                  key={`${entry.assignmentId}-${entry.activityId}`}
                  entry={{
                    activityTitle: entry.activityTitle,
                    unitTitle: entry.unitTitle ?? null,
                    unitEmoji: entry.unitEmoji ?? null,
                    subject: entry.subject ?? null,
                    startsAt: entry.startsAt,
                  }}
                  timeZone={plannedTimeZone}
                />
              ))}
            {/* The Tree's daily movement used to render here, as a second
                "TODAY" card pointing at the same map as the Frontier doorway
                two screens down. It is now a STATE of the one Tree card, on
                the Math tab where the map lives (Andy, 2026-07-26: the daily
                movement's canonical home is the Tree card). */}
            {/* The block heading is the card's, so the two gate together. With
                no live block the card keeps its own "Today's Math Playlists"
                title strip and takes no heading — claiming MATH WORKSHOP on a
                day with no workshop would be a lie. */}
            {/* Math cold-load boundary:
                PracticePlaylistCard owns the resolved Tree placement.
                Rather than report has-work through an effect and trigger a
                second parent commit, it receives the one elevated element.
                While any layout-affecting initial read remains unresolved,
                only the minimum playlist skeleton occupies this stack.
                Neither the real playlist nor the Tree hero paints yet.
                No already-painted hero is ever reordered.
                On resolve both paint together in their final order:
                caught-up playlists put the hero before the card;
                actionable playlists put the hero after the card.
                A legacy nothing-to-serve result removes the skeleton
                once the playlist query itself answers. */}
            {isMathTab && (
              <MathCardBoundary
                card="playlist"
                resetKey={refreshGeneration}
                fallback={
                  // The heroes are contained on their own, so they keep
                  // painting (in the card's caught-up order) around the notice.
                  <>
                    {mathCompletionCardElevated}
                    {mathTreeCardElevated}
                    {mathCheckInCardElevated}
                    <PracticePlaylistUnavailable
                      eyebrow={blockContext?.label}
                      eyebrowDetail={blockContext?.detail}
                    />
                  </>
                }
              >
                <PracticePlaylistCard
                  eyebrow={blockContext?.label}
                  eyebrowDetail={blockContext?.detail}
                  treeHero={mathTreeCardElevated}
                  completionHero={mathCompletionCardElevated}
                  checkInHero={mathCheckInCardElevated}
                />
              </MathCardBoundary>
            )}
            {isMathTab && (
              <MathCardBoundary card="calculator-license" resetKey={refreshGeneration}>
                <ScholarCalculatorLicenseCard />
              </MathCardBoundary>
            )}
            {isPrepTab && (
              <>
                {/* Today's wonders comes first, headed by the "I wonder…" box
                    (its one home), with the kid's Earlier wonders under it;
                    then the two plain questions — Done today? · Keep going —
                    then Coming up dates the planned class work that follows
                    and Prep activities close it. Homework is on the Now tab. */}
                <TodaysWonders ref={wonderBoxRef} />
                <ScholarPrepSections />
                <ComingUpCard />
                <PrepActivityCards />
              </>
            )}
            {isAppsTab && <AppLauncher minuteNow={minuteNow} />}
            {/* Now tab: Open from class — open-until work, between the class
                work and Homework (TRA-724). */}
            {isNowTab && openFromClassSection}
            {/* Now tab: Homework — every teacher's homework by school week,
                under the class work. It never hides or folds. Web twin:
                components/HomeworkSection.tsx. */}
            {isNowTab && !tabHomeworkWeek.isEmpty && (
              <HomeworkSectionNative
                week={tabHomeworkWeek}
                closures={weekClosures}
                nowMs={nowMs}
                timeZone={institutionTimeZone}
              />
            )}
            {/* Coming up — planned class work that hasn't started, below Your
                list, at any time of day. */}
            {isNowTab && <ComingUpCard hideWhenEmpty />}
            {/* Pick up where you left off — open class work the class section
                isn't showing, a sibling of Homework and Coming up. */}
            {isNowTab && pickUpItems.length > 0 && (
              <HomeSection label={PICK_UP_HEADING}>
                {pickUpItems.map((item, index) => (
                  <PlateWorkItem
                    key={sectionRowKey(item, index)}
                    item={item}
                    liveFocus={liveFocus}
                    nowMs={nowMs}
                    timeZone={institutionTimeZone}
                    closures={weekClosures}
                  />
                ))}
              </HomeSection>
            )}
            {/* A quiet day with nothing open, no Open from class and no Homework gets
                exactly ONE full-surface empty state, with the same "Start a
                Quest" way out the Quests tab offers. */}
            {isNowTab &&
              isQuiet &&
              livePushes.length === 0 &&
              pickUpItems.length === 0 &&
              tabYourList.isEmpty && (
                <EmptyState
                  size="lg"
                  icon={(size, color) => (
                    <SunHorizonIcon size={size} color={color} />
                  )}
                  title="Your day is clear"
                  hint={
                    hasQuestsWaiting
                      ? "Nothing is scheduled today. Your Quests are waiting whenever you want them."
                      : "Nothing is scheduled and nothing is open. Good time to start a Quest and follow something you're curious about."
                  }
                  cta={
                    hasQuestsWaiting
                      ? undefined
                      : {
                          label: "Start a Quest",
                          onPress: openWonderBox,
                          primary: true,
                          disabled: newQuestLocked,
                        }
                  }
                />
              )}
          </View>
        }
        ListEmptyComponent={
          isPrepTab ||
          isMathTab ||
          isAppsTab ||
          isNowTab ||
          (isSubjectTab && !tabYourList.isEmpty) ? undefined : (
            <View style={[styles.column, { paddingTop: HOME_SECTION_GAP }]}>
              <Text style={styles.empty}>Nothing open right now.</Text>
            </View>
          )
        }
        renderSectionHeader={({ section }) => (
          <View style={[styles.column, { paddingTop: HOME_SECTION_GAP }]}>
            <HomeSectionHead
              label={section.heading}
              tint={section.tint}
              icon={
                section.origin === "classFocus" ? (
                  <TargetIcon size={20} color={section.tint} />
                ) : section.origin === "homework" ? (
                  <HouseIcon size={20} color={section.tint} />
                ) : undefined
              }
              trailing={
                section.countText || (section.origin === "is" && isQuestTab) ? (
                  <View style={styles.sectionActions}>
                    {section.countText ? (
                      <Text style={styles.sectionCount}>{section.countText}</Text>
                    ) : null}
                    {/* "Propose a Quest", where "+ Start a Quest" was: a chat
                        whose tutor helps the kid say what they want to make,
                        then offers the proposal card (TRA-695). */}
                    {section.origin === "is" && isQuestTab ? (
                      <ProposeQuestButton disabled={newQuestLocked} />
                    ) : null}
                  </View>
                ) : null
              }
            />
          </View>
        )}
        // A list cell has no shared parent to hang a `gap` on, so each cell
        // owns its LEADING gap: the first row of a section hugs its label,
        // every later row falls back to the card rhythm. (This replaces the
        // Item/SectionSeparatorComponent pair — RN renders the section
        // separator both above the first row AND below the last one, so the
        // single height that pair could express was necessarily wrong at one
        // of the two ends; it was 2pt under the last card.)
        renderItem={({ item, index }) => (
          <View
            style={[
              styles.column,
              { paddingTop: index === 0 ? HOME_LABEL_GAP : HOME_GAP },
            ]}
          >
            {"kind" in item ? (
              item.kind === "quest-empty" ? (
                <QuestEmptyCard locked={newQuestLocked} />
              ) : item.kind === "quest-proposals" ? (
                <QuestProposalList
                  approved={questProposals?.approved}
                  offered={questProposals?.offered}
                  waiting={questProposals?.waiting}
                  unlocked={questProposals?.unlocked}
                />
              ) : (
                <PlateWorkItem
                  item={item}
                  liveFocus={liveFocus}
                  nowMs={nowMs}
                  timeZone={institutionTimeZone}
                  closures={weekClosures}
                />
              )
            ) : (
              <PlateWorkItem
                item={item}
                liveFocus={liveFocus}
                nowMs={nowMs}
                timeZone={institutionTimeZone}
                closures={weekClosures}
              />
            )}
          </View>
        )}
        renderSectionFooter={({ section }) =>
          section.origin === "is" && isQuestTab ? (
            // Every section here can self-gate to nothing — so this wrapper
            // carries neither padding nor gap. Each section owns its LEADING
            // gap instead (HOME_SECTION_GAP on its own root), which collapses
            // with it. Peer trails, then "Things to wonder about": the ONE
            // question queue, its question cards answered in place as before
            // and its other starters as rows with Ask, closing the tab
            // (review/quests-rebuilt-proposal.html, "Starters"). The kid's own
            // wonders live on Scholar's Prep with the box. Prep's "Keep going"
            // draws the same queue's top rows. Both wait for the first Welcome
            // beat (H1). Web twin: components/ScholarPlate.tsx.
            !newQuestLocked ? (
              <View style={styles.column}>
                <PeerTrails />
                <WonderStarters />
              </View>
            ) : null
          ) : null
        }
        ListFooterComponent={
          <View style={[styles.column, styles.stack, styles.footerStack]}>
            {/* A subject tab's slice of Open from class and Homework, under
                its class work — the same sections as Now's, so a
                homework-only subject isn't empty. Web twin:
                app/scholar/page.tsx. */}
            {isSubjectTab && openFromClassSection}
            {isSubjectTab && !tabHomeworkWeek.isEmpty && (
              <HomeworkSectionNative
                week={tabHomeworkWeek}
                closures={weekClosures}
                nowMs={nowMs}
                timeZone={institutionTimeZone}
              />
            )}
            {/* Math tab: the Tree card's QUIET state — the standing doorway to
                the scholar's frontier. It renders only when the elevated slot
                above is empty (nothing new, nothing moved today), so the two
                can never both be on screen. */}
            {isMathTab && (
              <MathCardBoundary card="tree-quiet" resetKey={refreshGeneration}>
                <MapHomeCard map="tree" slot="quiet" />
              </MathCardBoundary>
            )}
            {/* Apps live on the dedicated "Apps" tab now — the footer
                keeps only the dev manipulative launcher (dev-only). */}
            <DevManipulativeLauncher />
            <Pressable
              accessibilityRole="link"
              onPress={() => router.push("/how-it-works")}
              style={({ pressed }) => [
                styles.transparencyFooter,
                pressed && { opacity: 0.7 },
              ]}
            >
              <Text style={styles.transparencyText}>
                {RELATIONAL_LINE} {OVERSIGHT_LINE}{" "}
                <Text style={styles.transparencyLink}>See how it works.</Text>
              </Text>
            </Pressable>
          </View>
        }
      />
    );
    if (questSkyEnabled) {
      return (
        <>
          <Animated.View style={[styles.skyLayer, starsStyle]} pointerEvents="none">
            <View style={styles.skyDot1} /><View style={styles.skyDot2} /><View style={styles.skyDot3} />
            <View style={styles.skyDot4} /><View style={styles.skyDot5} /><View style={styles.skyDot6} />
          </Animated.View>
          <Animated.View style={[styles.skyHub, hubStyle]} pointerEvents="none">
            <Text style={styles.skyHubLabel}>YOUR EXPLORATION SKY</Text>
            <Text style={styles.skyHubSub}>where your curiosities converge</Text>
          </Animated.View>
          <Animated.View
            // This backdrop stays mounted with the Quests tab (hidden, not
            // unmounted, when another tab is active), so switching tabs never
            // replays a fade-from-black — the horizon is revealed with the tab.
            style={[styles.earthLayer, earthStyle]}
            pointerEvents="none"
          >
            <Svg height={ATMO_R + SKY_EXTRA + 4} width={W}>
              <Defs>
                <RadialGradient id="atmo" cx="50%" cy={EARTH_CY + SKY_EXTRA} r={ATMO_R} gradientUnits="userSpaceOnUse">
                  {/* Compressed atmosphere: a thin bright horizon rim, then
                      space arrives fast. The resting Quests peek only ever
                      shows this near-horizon slice, so bringing the dark
                      navy/black down close to the surface makes the peek read
                      as sky-at-the-edge-of-space (a few stars sit on top of
                      it). Opening the Sky is then pure parallax of this same
                      backdrop — no cross-fade. */}
                  <Stop offset={EARTH_FRAC} stopColor="#dfe6f0" stopOpacity="1" />
                  <Stop offset={EARTH_FRAC + (1 - EARTH_FRAC) * 0.045} stopColor="#a6c4ea" stopOpacity="1" />
                  <Stop offset={EARTH_FRAC + (1 - EARTH_FRAC) * 0.1} stopColor="#4c6ca8" stopOpacity="1" />
                  <Stop offset={EARTH_FRAC + (1 - EARTH_FRAC) * 0.17} stopColor="#26365c" stopOpacity="1" />
                  <Stop offset={EARTH_FRAC + (1 - EARTH_FRAC) * 0.3} stopColor="#0e1626" stopOpacity="1" />
                  <Stop offset={EARTH_FRAC + (1 - EARTH_FRAC) * 0.52} stopColor={SPACE_BG} stopOpacity="1" />
                  <Stop offset="1" stopColor={SPACE_BG} stopOpacity="1" />
                </RadialGradient>
              </Defs>
              <Rect x="0" y="0" width={W} height={ATMO_R + SKY_EXTRA + 4} fill="url(#atmo)" />
              <Circle cx={W / 2} cy={EARTH_CY + SKY_EXTRA} r={EARTH_R} fill={colors.bgSubtle} />
            </Svg>
          </Animated.View>
          {/* A few stars resting on the darkened Quests peek — painted above
              the atmosphere shell but below the cards, so they sit only in
              the peek band. Steady opacity (no fade): the full skyLayer field
              behind the atmosphere takes over as the pull uncovers it, so the
              open is continuous parallax rather than a cross-fade. */}
          <View style={styles.peekStars} pointerEvents="none">
            <View style={styles.peekStar1} />
            <View style={styles.peekStar2} />
            <View style={styles.peekStar3} />
            <View style={styles.peekStar4} />
            <View style={styles.peekStar5} />
          </View>
          {/* Rest-state affordance for the pull-to-Sky gesture, centered on
              the peek. Fades out as the pull begins (skyHintStyle). */}
          <Animated.View style={[styles.skyHint, skyHintStyle]} pointerEvents="none">
            <Text style={styles.skyHintText}>Swipe down for Sky</Text>
          </Animated.View>

          <Animated.View style={[styles.contentLayer, contentLayerStyle]}>
            {list}
          </Animated.View>
        </>
      );
    }
    return list;
  };

  return (
    <>
      {header}
      {roomCueChrome}
      <View style={styles.homeRoot}>
        <PagerView
          ref={pagerRef}
          // The pager owns the page-surface colour because `overdrag` bounces
          // reveal the pager's OWN background past the first/last tab — against
          // the black homeRoot that read as a hole at the ends of the strip.
          style={[styles.tabFill, { backgroundColor: colors.bgSubtle }]}
          initialPage={activePageIndex}
          // Rubber-band at the first/last tab (iOS). Without it a swipe past
          // either end is dead on arrival, which reads as "the gesture broke"
          // rather than "there is nothing further" — the bounce IS the feedback.
          overdrag={true}
          onPageSelected={(e) => {
            const index = e.nativeEvent.position;
            currentPageRef.current = index;
            setActiveTab(homeTabKeyForIndex(pageKeys, index));
          }}
        >
          {pageKeys.map((tab, index) => {
            // The active Quests tab paints SPACE_BG so its horizon backdrop
            // sits against space; every other page is a plain light surface.
            // It used to be left transparent and let the black homeRoot show
            // through, but the pager's overdrag bounce reveals the pager's own
            // background at the ends — so the two jobs that one black surface
            // was doing had to be split: the pager carries the page surface
            // colour (what the bounce reveals) and the sky page carries space.
            const questSky = view === "active" && tab === "quests";
            // Lazy mount, widened by ONE page either side of the active one.
            // A visited tab renders its real list and STAYS mounted (the pager
            // keeps every page mounted) to keep its subscriptions warm; an
            // unvisited far-away tab renders a cheap placeholder so its
            // queries don't fire on first paint.
            //
            // The neighbours have to be mounted EAGERLY rather than on arrival:
            // `onPageSelected` fires only once a swipe has SETTLED, so gating
            // on it alone drags the scholar into a blank page and pops the
            // content in afterwards — the one thing a swipe affordance must
            // not do. Mounting ±1 keeps at most three tabs live and means the
            // page you are swiping toward is already painted before it is
            // revealed. Mounting mid-gesture off `onPageScroll` was the
            // alternative and is worse: it renders during the drag.
            const mounted =
              renderableTabs.includes(tab) ||
              Math.abs(index - activePageIndex) === 1;
            return (
              <View
                key={tab}
                style={[
                  styles.tabFill,
                  {
                    backgroundColor: questSky ? SPACE_BG : colors.bgSubtle,
                  },
                ]}
              >
                {mounted ? (
                  view === "archived" ? renderArchivedTab(tab) : renderTabList(tab)
                ) : (
                  <View style={styles.tabFill} />
                )}
              </View>
            );
          })}
        </PagerView>
      </View>
      <BirthdayConfetti active={isOwnBirthday} dayKey={institutionDayKey} />
    </>
  );
}

/**
 * The Math tab's per-card render-error wall (see ContainmentBoundary). Only
 * the playlist gets a visible fallback: it is the tab's reason to exist, so a
 * silent gap there would read as "no math today". Every other Math card
 * already self-gates to nothing on its own data, so nothing is its honest
 * failure state too.
 */
function MathCardBoundary({
  card,
  resetKey,
  fallback,
  children,
}: {
  card: string;
  resetKey: number;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <ContainmentBoundary
      resetKey={resetKey}
      fallback={fallback}
      onCatch={(error) =>
        console.error(`[home] Math ${card} card threw in render — contained until the next refresh`, error)
      }
    >
      {children}
    </ContainmentBoundary>
  );
}

function QuestEmptyCard({ locked }: { locked: boolean }) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // "Things to wonder about" draws the question queue at the end of this
  // section; "No Quests yet" above open questions contradicts it. It reads
  // the queue itself (the subscription Prep's "Keep going" shares).
  // Contained: an older backend (deploy skew) lacks this query; an error
  // just shows the empty line.
  const { data: queue } = useContainedQuery(api.questionQueue.forSelf, locked ? "skip" : {});
  if (!locked && queue !== undefined && queue.length > 0) return null;
  // Boring empty state, matching the other tabs' muted line.
  return (
    <Text style={styles.empty}>
      {locked ? "After you finish Welcome" : "No Quests yet."}
    </Text>
  );
}

// Quiet, always-first "Continue Welcome" pin for the self-paced onboarding
// quest — the later beats would otherwise sink under each day's fresh work.
// Stays first until the unit is complete. Never a lock.
function OnboardingPinCard({ pin }: { pin: OnboardingPin }) {
  const router = useRouter();
  const createSession = useMutation(api.sessions.create);
  const [starting, setStarting] = useState(false);
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const started = pin.completedCount > 0 || pin.sessionId !== null;

  const open = async () => {
    if (starting) return;
    Haptics.selectionAsync();
    if (pin.sessionId) {
      router.push({
        pathname: "/session/[id]",
        params: { id: pin.sessionId, title: pin.nextBeatTitle },
      });
      return;
    }
    setStarting(true);
    try {
      const result = await createSession({
        activityId: pin.activityId,
        ...(pin.assignmentId ? { assignmentId: pin.assignmentId } : {}),
      });
      if (result?.id) {
        router.push({
          pathname: "/session/[id]",
          params: { id: result.id, title: pin.nextBeatTitle },
        });
      }
    } catch (e) {
      console.warn("[onboarding-pin] start failed", e);
    } finally {
      setStarting(false);
    }
  };

  return (
    <HomeSection label="Welcome">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Welcome — next: ${pin.nextBeatTitle}`}
        onPress={open}
        disabled={starting}
        style={({ pressed }) => [
          styles.onboardingPin,
          pressed && { opacity: 0.85 },
          starting && { opacity: 0.6 },
        ]}
      >
        <Text style={styles.onboardingEmoji}>{pin.emoji || "🧭"}</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          {/* The section heading already says WELCOME, so the card leads with
              the ACTIVITY the scholar is actually being sent to. */}
          <Text style={styles.onboardingTitle} numberOfLines={2}>
            {pin.nextBeatTitle}
          </Text>
          <Text style={styles.onboardingNext} numberOfLines={1}>
            {started ? "Pick up where you left off" : "Your first step"}
          </Text>
        </View>
        <View style={{ alignItems: "flex-end", gap: 2 }}>
          <Text style={styles.onboardingCta}>{started ? "Continue" : "Start"} ›</Text>
          <Text style={styles.onboardingCount}>
            {pin.completedCount} of {pin.totalCount}
          </Text>
        </View>
      </Pressable>
    </HomeSection>
  );
}

// Archive, for every Home item that stands for a real session
// (review/home-finished-filter.html). The row draws the wonder rows' quiet ×
// (DismissButton) after its verb, wired to `archiveNow`, and spreads
// `a11yProps` onto its Pressable so VoiceOver gets the same action by name on
// the row itself. A tap archives at once, with no confirm: the Archived filter
// puts it back, and relaunching assigned work resumes a session the scholar
// archived, so archiving live work loses nothing. An item with no session yet
// (a not-started start row) gets nothing (a teacher-archived session never
// sits on the plate). The Welcome pin has none either (web parity): it stays
// pinned until onboarding is done, so archiving it would change nothing the
// scholar can see.
function useHomeRowArchive({
  sessionId,
}: {
  sessionId: Id<"sessions"> | null | undefined;
}): {
  archiveNow: (() => void) | null;
  a11yProps: Pick<PressableProps, "accessibilityActions" | "onAccessibilityAction">;
} {
  const archive = useMutation(api.sessions.archive);
  const id = sessionId ?? null;
  if (!id) return { archiveNow: null, a11yProps: {} };
  const archiveNow = () => {
    archive({ id }).catch((err: unknown) => {
      console.error("Failed to archive session:", err);
      Alert.alert(serverErrorMessage(err, HOME_ARCHIVE_COPY.archiveFailed));
    });
  };
  return {
    archiveNow,
    a11yProps: {
      accessibilityActions: [
        { name: "archive", label: HOME_ARCHIVE_COPY.archiveAction },
      ],
      onAccessibilityAction: (e) => {
        if (e.nativeEvent.actionName === "archive") archiveNow();
      },
    },
  };
}

// Shared open/start behavior for a plate row (a started session → open it; a
// not-started assigned activity → create the session then open; a web activity
// → launch the embedded webview). Used by both PlateCard and ChoiceOptionRow.
function useRowAction(row: PlateRow) {
  const router = useRouter();
  const convex = useConvex();
  const createSession = useMutation(api.sessions.create);
  const openOfflineHomework = useMutation(api.sessions.openOfflineHomework);
  const [starting, setStarting] = useState(false);
  // Offline homework and offline open-until work open their read-only page.
  const isOfflinePage = opensOfflinePage(row);

  const open = async () => {
    if (starting) return;
    Haptics.selectionAsync();
    if (isOfflinePage) {
      if (!row.activityId || !row.assignmentId) return;
      setStarting(true);
      try {
        const result = await openOfflineHomework({
          activityId: row.activityId,
          assignmentId: row.assignmentId,
        });
        router.push({
          pathname: "/session/[id]",
          params: { id: result.id, title: row.title },
        });
      } catch (e) {
        console.warn("[offline-homework] open failed", e);
        Alert.alert(
          "Couldn’t open that",
          "Check your connection and try again.",
        );
      } finally {
        setStarting(false);
      }
      return;
    }
    if (row.activityKind === "web" && row.activityId) {
      setStarting(true);
      try {
        const detail = await convex.query(api.activities.getPublic, {
          id: row.activityId,
        });
        const webUrl = detail?.webUrl;
        if (!webUrl) {
          Alert.alert(
            "No website yet",
            "Ask your teacher to add the website URL for this activity.",
          );
          return;
        }
        const urlError = webEmbedUrlError(webUrl);
        if (urlError) {
          Alert.alert("Couldn’t open this activity", urlError);
          return;
        }
        openWebActivity({
          activityId: row.activityId,
          ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}),
          title: detail?.title ?? row.title,
          url: webUrl,
          allowedHosts: detail?.webAllowedHosts ?? null,
          externalAppId: detail?.externalAppId ?? null,
          gestureMode: "page",
        });
      } catch (e) {
        console.warn("[plate-web] launch failed", e);
        Alert.alert(
          "Couldn’t open this activity",
          "Check your connection and try again.",
        );
      } finally {
        setStarting(false);
      }
      return;
    }
    // Games open in the root GameHost — no chat session, no webview. The host
    // resolves the game and its frozen config itself.
    if (row.activityKind === "game" && row.activityId) {
      openGameActivity({
        activityId: row.activityId,
        ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}),
        activityTitle: row.title,
      });
      return;
    }
    if (row.activityKind === "problem_set" && row.practiceSkillKey) {
      router.push({
        pathname: "/practice",
        params: { skill: row.practiceSkillKey },
      });
      return;
    }
    if (row.sessionId) {
      router.push({
        pathname: "/session/[id]",
        params: { id: row.sessionId, title: row.title },
      });
      return;
    }
    // Not-started assigned activity: create the session, then open it.
    if (!row.activityId) return;
    setStarting(true);
    try {
      const result = await createSession({
        activityId: row.activityId,
        ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}),
      });
      if (result?.id) {
        router.push({
          pathname: "/session/[id]",
          params: { id: result.id, title: row.title },
        });
      }
    } catch (e) {
      console.warn("[start] failed", e);
      Alert.alert(
        "Couldn't start that activity",
        "Please try again.",
      );
    } finally {
      setStarting(false);
    }
  };

  return { open, starting, isOfflinePage };
}

// ── Homework on the Now tab ────────────────────────────────────────────────
// One surface split by quiet subheadings — This weekend (Sat/Sun only), This
// week, Late, Next week, Later, No date — each left out when empty (vendored
// shared/homeworkList.ts). Rows carry the plain "Start ›" / "Continue ›" /
// "Open ›"; in Next week and Later a row with nothing to open yet is a
// forecast (homeworkRowCta). It also draws Open from class (TRA-724): one
// list from buildYourList, with no subheading. Web twin:
// components/HomeworkSection.tsx.
function HomeworkSectionNative({
  heading = HOMEWORK_SECTION_HEADING,
  week,
  closures,
  nowMs,
  timeZone,
  children,
}: {
  /** The section's header: Homework, or Open from class. */
  heading?: string;
  week: HomeworkWeek<PlateRow>;
  closures: HomeworkClosures;
  nowMs: number;
  timeZone: string;
  /** Open from class's open-until gives (PushRows), under its rows. */
  children?: ReactNode;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const rowKey = (row: PlateRow) =>
    `${row.assignmentId ?? ""}::${row.activityId ?? ""}::${row.sessionId ?? ""}`;

  return (
    <HomeSection label={heading}>
      {!week.isEmpty && (
        <View style={styles.hwListCard}>
          {week.sections.map((section, index) => (
            <View
              key={section.key}
              style={index > 0 ? styles.hwListGroupDivided : undefined}
            >
              {section.heading != null ? (
                <Text style={styles.hwListGroupHeading}>
                  {section.heading}
                  {section.range ? (
                    <Text style={styles.hwSectionRange}>{`  ${section.range}`}</Text>
                  ) : null}
                </Text>
              ) : null}
              {section.items.map((row) => {
                const cta = homeworkRowCta(row, {
                  isOffline: opensOfflinePage(row),
                  forecast: !section.actionable,
                  nowMs,
                });
                return cta ? (
                  <HomeworkListNativeRow
                    key={rowKey(row)}
                    row={row}
                    cta={cta}
                    closures={closures}
                    nowMs={nowMs}
                    timeZone={timeZone}
                  />
                ) : (
                  <View key={rowKey(row)} style={styles.hwListRow}>
                    <HomeworkRowLayoutNative
                      row={row}
                      isOffline={row.activityKind === "offline"}
                      closures={closures}
                      nowMs={nowMs}
                      timeZone={timeZone}
                      cta={null}
                    />
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      )}
      {children}
    </HomeSection>
  );
}

// The row's status: the DueChip ("due this week" on the week's last school
// day) or the open-until pill. Reopened work past its date shows none
// (web twin: RowStatus in components/HomeworkSection.tsx).
function HomeworkRowStatus({
  row,
  closures,
  nowMs,
  timeZone,
}: {
  row: PlateRow;
  closures: HomeworkClosures;
  nowMs: number;
  timeZone: string;
}) {
  if (row.openUntil != null) {
    return <StatusChip>{openUntilPhrase(row.openUntil, timeZone, nowMs)}</StatusChip>;
  }
  if (!showsHomeworkDueChip(row, nowMs, timeZone)) return null;
  return (
    <DueChip dueAt={row.dueAt} nowMs={nowMs} timeZone={timeZone} closures={closures} />
  );
}

// One homework row: glyph · title + "Subject · with Teacher" · pill · CTA.
// The pill sits on the right, centered on the title line, immediately left
// of a fixed-width CTA slot; a row with no CTA keeps the empty slot so every
// pill lines up (web twin: RowLayout in components/HomeworkSection.tsx).
function HomeworkRowLayoutNative({
  row,
  isOffline,
  closures,
  nowMs,
  timeZone,
  cta,
}: {
  row: PlateRow;
  isOffline: boolean;
  closures: HomeworkClosures;
  nowMs: number;
  timeZone: string;
  cta: React.ReactNode;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const meta = homeworkListRowMeta({
    // `?? row.subject`: an older backend's row (deploy skew) has no label.
    subject: row.subjectLabel ?? row.subject,
    teacherName: row.teacherName,
    isOffline,
  });
  const hasStatus =
    row.openUntil != null || showsHomeworkDueChip(row, nowMs, timeZone);
  return (
    <>
      <View style={styles.hwListRowMain}>
        <Text style={styles.hwListEmoji} importantForAccessibility="no">
          {row.unitEmoji ?? ""}
        </Text>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={styles.hwDueTodayTitle} numberOfLines={2}>
            {row.title}
          </Text>
          {meta ? (
            <Text style={styles.hwDueTodayMeta} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.hwRowTrail}>
        {hasStatus ? (
          <HomeworkRowStatus
            row={row}
            closures={closures}
            nowMs={nowMs}
            timeZone={timeZone}
          />
        ) : null}
        <View style={styles.hwCtaSlot}>{cta}</View>
      </View>
    </>
  );
}

function HomeworkListNativeRow({
  row,
  cta,
  closures,
  nowMs,
  timeZone,
}: {
  row: PlateRow;
  cta: HomeworkCta;
  closures: HomeworkClosures;
  nowMs: number;
  timeZone: string;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { open, starting, isOfflinePage } = useRowAction(row);
  // No archive × here: archiving a started homework session would
  // hide live, unfinished work from its only home (web twin: HomeworkRow).
  const actionable = !starting;

  return (
    <Pressable
      onPress={actionable ? open : undefined}
      accessibilityRole="button"
      accessibilityLabel={row.title}
      accessibilityState={{ disabled: !actionable }}
      style={({ pressed }) => [
        styles.hwListRow,
        pressed && actionable && styles.cardPressed,
        starting && { opacity: 0.7 },
      ]}
    >
      <HomeworkRowLayoutNative
        row={row}
        isOffline={isOfflinePage}
        closures={closures}
        nowMs={nowMs}
        timeZone={timeZone}
        cta={
          <Text style={styles.open}>
            {starting ? "Opening…" : `${cta} ›`}
          </Text>
        }
      />
    </Pressable>
  );
}

function PlateUnitBand({
  row,
  showProgress = true,
}: {
  row: PlateRow;
  showProgress?: boolean;
}) {
  const router = useRouter();
  const colors = useColors();
  const section = sectionMeta(colors)[row.origin];

  const openUnitProgress = () => {
    if (!row.unitId) return;
    Haptics.selectionAsync();
    router.push({
      pathname: "/unit-progress" as never,
      params: {
        unitId: row.unitId,
        title: row.unitTitle ?? "Unit progress",
        ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}),
      },
    });
  };

  return (
    <UnitBand
      emoji={row.unitEmoji}
      title={row.unitTitle}
      teacherName={row.teacherName}
      subtle={section.subtle}
      muted={section.muted}
      tint={section.tint}
      progress={
        showProgress
          ? {
              completedCount: row.unitCompletedCount ?? null,
              activityCount: row.unitActivityCount ?? null,
            }
          : undefined
      }
      onPress={openUnitProgress}
      accessibilityLabel={`Where you are in ${row.unitTitle ?? "this unit"}`}
    />
  );
}

function PlateWorkItem({
  item,
  liveFocus,
  nowMs,
  timeZone,
  closures,
}: {
  item: SectionRow;
  liveFocus: PlateClassFocus;
  nowMs: number;
  timeZone: string;
  /** The school's closures, for the "this week" due phrase. */
  closures: HomeworkClosures;
}) {
  if ("kind" in item) {
    if (item.kind === "choice-group") {
      return (
        <ChoiceMenuCard group={item} />
      );
    }
    if (item.kind === "unit-group") {
      return (
        <UnitActivityGroup
          group={item}
          liveFocus={liveFocus}
          nowMs={nowMs}
          timeZone={timeZone}
          closures={closures}
        />
      );
    }
    return null;
  }
  return (
    <PlateCard
      row={item}
      liveFocus={liveFocus}
      nowMs={nowMs}
      timeZone={timeZone}
      closures={closures}
    />
  );
}

function UnitActivityGroup({
  group,
  liveFocus,
  nowMs,
  timeZone,
  closures,
}: {
  group: UnitActivityGroupRow;
  liveFocus: PlateClassFocus;
  nowMs: number;
  timeZone: string;
  /** The school's closures, for the "this week" due phrase. */
  closures: HomeworkClosures;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const first = group.rows[0];
  if (!first) return null;

  return (
    <View style={styles.card}>
      <View style={styles.cardSurface}>
        <PlateUnitBand
          row={first}
        />
        {group.rows.map((row, index) => (
          <PlateActivityRow
            key={String(row.sessionId ?? row.activityId ?? index)}
            row={row}
            liveFocus={liveFocus}
            hasUnitStrip
            showDivider={index > 0}
            nowMs={nowMs}
            timeZone={timeZone}
            closures={closures}
          />
        ))}
      </View>
    </View>
  );
}

function PlateCard({
  row,
  liveFocus,
  nowMs,
  timeZone,
  closures,
}: {
  row: PlateRow;
  liveFocus: PlateClassFocus;
  nowMs: number;
  timeZone: string;
  /** The school's closures, for the "this week" due phrase. */
  closures: HomeworkClosures;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const hasUnitStrip = !!row.unitId;

  return (
    <View style={styles.card}>
      <View style={styles.cardSurface}>
        {hasUnitStrip ? (
          <PlateUnitBand
            row={row}
          />
        ) : null}
        <PlateActivityRow
          row={row}
          liveFocus={liveFocus}
          hasUnitStrip={hasUnitStrip}
          nowMs={nowMs}
          timeZone={timeZone}
          closures={closures}
        />
      </View>
    </View>
  );
}

function PlateActivityRow({
  row,
  liveFocus,
  hasUnitStrip,
  showDivider = false,
  nowMs,
  timeZone,
  closures,
}: {
  row: PlateRow;
  liveFocus: PlateClassFocus;
  hasUnitStrip: boolean;
  showDivider?: boolean;
  nowMs: number;
  timeZone: string;
  /** The school's closures, for the "this week" due phrase. */
  closures: HomeworkClosures;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { open, starting, isOfflinePage } = useRowAction(row);
  // A trailing × archives any row that has a session (an open exploration, a
  // continuation, started class or homework work). Web twin: ScholarPlate's
  // archive ×.
  const { archiveNow, a11yProps } = useHomeRowArchive(row);
  const progress =
    row.unitCompletedCount != null && row.unitActivityCount != null
      ? `${row.unitCompletedCount} of ${row.unitActivityCount}`
      : null;
  const metaParts = hasUnitStrip
    ? []
    : ([row.unitTitle, progress].filter(Boolean) as string[]);
  const context = row.description ?? row.lastMessagePreview ?? null;
  const eta = row.etaMinutes ? `~${row.etaMinutes} min` : null;
  const subParts = [
    !hasUnitStrip && row.teacherName ? `with ${row.teacherName}` : null,
    eta,
  ].filter(Boolean) as string[];
  // "The turn, not the bell": this row IS the class-focus activity the room
  // is on right now (never a countdown — a soft phase + a wall-clock label).
  const matchesLiveFocus =
    row.origin === "classFocus" &&
    !!liveFocus?.unitId &&
    String(row.unitId ?? "") === liveFocus.unitId;
  const roomPhase = useRoomTurnPhase(matchesLiveFocus ? liveFocus?.endsAt ?? null : null);
  const roomTurnLine =
    matchesLiveFocus && liveFocus ? liveFocusLine(roomPhase, liveFocus) : null;

  // Secondary overdue read on All / subject cards (web parity, ScholarPlate):
  // a small orange "was due X" line on past-due homework. Derived from Home's
  // ticking nowMs (30s) + the institution tz, so it acquires/updates across
  // institution midnight while mounted.
  const dueInfo =
    row.origin === "homework"
      ? homeworkDueStatus(row.dueAt, nowMs, timeZone, closures)
      : null;
  // The plate is a BROWSE surface: it deliberately shows a deadline only once
  // it is late, because a chip on every homework row would be deadline noise on
  // a screen about choosing work. The SELECTION is the plate's; the rendering
  // is the shared one (review/scholar-activity-row-rationalization.html §4).
  // Reopened work is never late (shared/homeworkList.ts), so it gets no
  // late chip here either.
  const isOverdue = dueInfo?.status === "overdue" && !row.isReopenedComplete;

  return (
    <View
      style={[styles.cardBody, showDivider && styles.choiceRowDivider]}
    >
      <Pressable
        onPress={open}
        {...a11yProps}
        disabled={starting}
        accessibilityRole="button"
        accessibilityLabel={row.title}
        accessibilityState={{ disabled: starting }}
        style={({ pressed }) => [
          styles.cardBodyMain,
          archiveNow && styles.cardBodyMainWithArchive,
          pressed && styles.cardPressed,
        ]}
      >
      {/* The activity's emoji in a fixed lead column (the same column Your
          list rows use), so every row on Now shares one text edge. Status
          is the button: Start / Continue. Web twin: UnitGroupRow. */}
      <View style={styles.leadRow}>
      <Text style={styles.leadEmoji} importantForAccessibility="no">
        {row.unitEmoji ?? ""}
      </Text>
      <View style={styles.cardLeft}>
        <View style={styles.titleRow}>
          <Text style={styles.cardTitle} numberOfLines={2}>
            {row.title}
          </Text>
        </View>
        {metaParts.length > 0 && (
          <Text style={styles.cardMeta} numberOfLines={1}>
            {metaParts.join(" · ")}
          </Text>
        )}
        {context && (
          <Text style={styles.cardContext} numberOfLines={2}>
            {context}
          </Text>
        )}
        {roomTurnLine ? (
          <Text style={styles.cardSubRoomTurn} numberOfLines={1}>
            {roomTurnLine}
          </Text>
        ) : subParts.length > 0 && (
          <Text style={styles.cardSub} numberOfLines={1}>
            {subParts.join(" · ")}
          </Text>
        )}
        {isOverdue ? (
          <View style={styles.dueChipWrap}>
            <DueChip dueAt={row.dueAt} nowMs={nowMs} timeZone={timeZone} closures={closures} />
          </View>
        ) : null}
      </View>
      </View>
      <View style={styles.ctaWrap}>
        {starting ? (
          <ActivityIndicator color={colors.violet} />
        ) : (
          <Text style={styles.open}>
            {isOfflinePage
              ? "Open ›"
              : row.activityKind === "web" || row.activityKind === "game"
                ? "Open ›"
                : row.isContinuation || !row.notStarted
                  ? "Continue ›"
                  : "Start ›"}
          </Text>
        )}
      </View>
      </Pressable>
      {archiveNow ? (
        <View style={styles.rowArchive}>
          <DismissButton
            action={HOME_ARCHIVE_COPY.archiveAction}
            label={row.title}
            disabled={starting}
            onPress={archiveNow}
          />
        </View>
      ) : null}
    </View>
  );
}

// A choice lesson: a unit band + a violet "Choose N of these" strip, then each
// option as a tappable row. Mirrors the web ChoiceMenuCard (scholar parity).
function ChoiceMenuCard({
  group,
}: {
  group: ChoiceGroupRow;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const options = group.options;
  const first = options[0];
  if (!first) return null;
  const pickCount = first?.choicePickCount ?? 1;
  const pickedCount = first?.choicePickedCount ?? 0;
  const optionCount = first?.choiceOptionCount ?? options.length;
  const instruction =
    pickCount > 1
      ? `Choose ${pickCount} of these ${optionCount}`
      : `Choose one of these ${optionCount}`;
  const hasUnit = !!first.unitId;

  return (
    <View style={styles.card}>
      <View style={styles.cardSurface}>
        {hasUnit && (
          <PlateUnitBand
            row={first}
            showProgress={false}
          />
        )}
        <View style={styles.choiceStrip}>
          <Text style={styles.choiceStripLabel}>◈ {instruction}</Text>
          {pickCount > 1 && pickedCount > 0 && (
            <Text style={styles.choiceStripCount}>
              picked {pickedCount}/{pickCount}
            </Text>
          )}
        </View>
        {options.map((opt, i) => (
          <ChoiceOptionRow
            key={String(opt.activityId ?? opt.sessionId ?? i)}
            row={opt}
            showDivider={i > 0}
          />
        ))}
      </View>
    </View>
  );
}

function ChoiceOptionRow({
  row,
  showDivider,
}: {
  row: PlateRow;
  showDivider: boolean;
}) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { open, starting, isOfflinePage } = useRowAction(row);
  const { archiveNow, a11yProps } = useHomeRowArchive(row);
  const eta = row.etaMinutes ? `~${row.etaMinutes} min` : null;
  const context = isOfflinePage
    ? row.description ?? null
    : row.lastMessagePreview ?? null;

  return (
    <View style={[styles.cardBody, showDivider && styles.choiceRowDivider]}>
    <Pressable
      onPress={open}
      {...a11yProps}
      disabled={starting}
      accessibilityRole="button"
      accessibilityLabel={row.title}
      accessibilityState={{ disabled: starting }}
      style={({ pressed }) => [
        styles.cardBodyMain,
        archiveNow && styles.cardBodyMainWithArchive,
        pressed && styles.cardPressed,
      ]}
    >
      <View style={styles.leadRow}>
      <Text style={styles.leadEmoji} importantForAccessibility="no">
        {row.unitEmoji ?? ""}
      </Text>
      <View style={styles.cardLeft}>
        <Text style={styles.cardTitle} numberOfLines={2}>
          {row.title}
        </Text>
        {eta && (
          <Text style={styles.cardSub} numberOfLines={1}>
            {eta}
          </Text>
        )}
        {context ? (
          <Text style={styles.cardContext} numberOfLines={2}>
            {context}
          </Text>
        ) : null}
      </View>
      </View>
      <View style={styles.ctaWrap}>
        {starting ? (
          <ActivityIndicator color={colors.violet} />
        ) : (
          <Text style={styles.open}>
            {isOfflinePage
              ? "Open ›"
              : row.activityKind === "web" || row.activityKind === "game"
                ? "Open ›"
                : row.isContinuation || !row.notStarted
                  ? "Continue ›"
                  : "Start ›"}
          </Text>
        )}
      </View>
    </Pressable>
      {archiveNow ? (
        <View style={styles.rowArchive}>
          <DismissButton
            action={HOME_ARCHIVE_COPY.archiveAction}
            label={row.title}
            disabled={starting}
            onPress={archiveNow}
          />
        </View>
      ) : null}
    </View>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.bgSubtle,
  },
  staffLanding: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.bgSubtle,
    paddingHorizontal: 32,
    gap: 12,
  },
  staffLandingTitle: {
    fontSize: 22,
    fontFamily: fonts.bold,
    color: c.navy,
    textAlign: "center",
  },
  staffLandingChip: {
    backgroundColor: c.violetSubtle,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  staffLandingChipText: {
    fontSize: 12,
    fontFamily: fonts.semibold,
    color: c.violet,
    letterSpacing: 0.3,
  },
  staffLandingBody: {
    fontSize: 15,
    fontFamily: fonts.regular,
    color: c.charcoalSubtle,
    textAlign: "center",
    maxWidth: 420,
  },
  homeRoot: {
    flex: 1,
    backgroundColor: SPACE_BG,
    overflow: "hidden",
  },
  skyLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  earthLayer: { position: "absolute", top: -900, left: 0, right: 0 },
  skyDot1: { position: "absolute", top: 70, left: 48, width: 3, height: 3, borderRadius: 2, backgroundColor: "#cfd6ff", opacity: 0.8 },
  skyDot2: { position: "absolute", top: 150, right: 70, width: 4, height: 4, borderRadius: 2, backgroundColor: "#a98bff", opacity: 0.7 },
  skyDot3: { position: "absolute", top: 280, left: 120, width: 2, height: 2, borderRadius: 1, backgroundColor: "#cfd6ff", opacity: 0.5 },
  skyDot4: { position: "absolute", bottom: 220, right: 130, width: 3, height: 3, borderRadius: 2, backgroundColor: "#cfd6ff", opacity: 0.6 },
  skyDot5: { position: "absolute", bottom: 120, left: 60, width: 5, height: 5, borderRadius: 3, backgroundColor: "#a98bff", opacity: 0.5 },
  skyDot6: { position: "absolute", top: 360, right: 160, width: 2, height: 2, borderRadius: 1, backgroundColor: "#cfd6ff", opacity: 0.6 },
  peekStars: { position: "absolute", top: 0, left: 0, right: 0, height: 132 },
  peekStar1: { position: "absolute", top: 24, left: 70, width: 3, height: 3, borderRadius: 2, backgroundColor: "#e8ecff", opacity: 0.95 },
  peekStar2: { position: "absolute", top: 46, right: 110, width: 2, height: 2, borderRadius: 1, backgroundColor: "#cfd6ff", opacity: 0.8 },
  peekStar3: { position: "absolute", top: 70, left: 168, width: 2, height: 2, borderRadius: 1, backgroundColor: "#a98bff", opacity: 0.85 },
  peekStar4: { position: "absolute", top: 90, right: 200, width: 3, height: 3, borderRadius: 2, backgroundColor: "#cfd6ff", opacity: 0.7 },
  peekStar5: { position: "absolute", top: 38, left: 300, width: 2, height: 2, borderRadius: 1, backgroundColor: "#cfd6ff", opacity: 0.7 },
  skyHint: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center", paddingTop: 22 },
  skyHintText: {
    color: "#eaf0ff",
    fontFamily: fonts.medium,
    fontSize: 13.5,
    letterSpacing: 0.4,
    opacity: 0.9,
  },
  skyHub: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingTop: 110,
  },
  skyHubLabel: { color: "#a98bff", fontFamily: fonts.bold, fontSize: 12.5, letterSpacing: 1.6 },
  skyHubSub: { color: "#cfd6ff", fontFamily: fonts.regular, fontSize: 15, marginTop: 6 },
  contentLayer: {
    flex: 1,
    marginTop: 0,
    backgroundColor: "transparent",
    overflow: "hidden",
  },
  listFrame: {
    flex: 1,
    width: "100%",
  },
  listContent: {
    width: "100%",
    flexGrow: 1,
    paddingTop: 32,
    paddingBottom: 20,
  },
  listFooter: {
    // Absorb the leftover viewport height (see the prop's comment) so the
    // transparency line's own `marginTop: "auto"` can pin it to the bottom
    // without dragging the Frontier card down with it.
    flexGrow: 1,
  },
  // Stretches to fill the grown footer cell, which is what gives the
  // transparency line's `marginTop: "auto"` some slack to absorb.
  footerStack: { paddingTop: HOME_GAP, flexGrow: 1 },
  // The reading-width column every Home block sits in. Horizontal only — all
  // vertical spacing is a `gap` on the stack (or a cell's paddingTop).
  column: {
    width: "100%",
    maxWidth: COLUMN_MAX_WIDTH,
    alignSelf: "center",
    paddingHorizontal: 24,
  },
  stack: { gap: HOME_GAP },
  // Fills a pager page (and the cheap placeholder for an unvisited tab). The
  // pager keeps every page mounted, so a visited tab's list — and its Convex
  // subscriptions — stay warm across swipes without re-fetching or re-mounting.
  tabFill: { flex: 1 },
  empty: {
    textAlign: "center",
    color: c.fgMuted,
    fontSize: 17,
    lineHeight: 25,
    fontFamily: fonts.regular,
    paddingHorizontal: 12,
  },
  transparencyFooter: {
    width: "100%",
    // Pinned to the bottom of the viewport when the tab is short (the footer
    // cell grows into the slack); collapses to the plain HOME_GAP when the
    // content is tall enough to scroll.
    marginTop: "auto",
    paddingHorizontal: 8,
    paddingVertical: 18,
  },
  transparencyText: {
    color: c.charcoalSubtle,
    fontSize: 13,
    lineHeight: 20,
    fontFamily: fonts.regular,
    textAlign: "center",
  },
  transparencyLink: {
    color: c.charcoalMuted,
    fontFamily: fonts.semibold,
    textDecorationLine: "underline",
  },
  onboardingPin: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.bg,
    paddingVertical: 16,
    paddingHorizontal: 18,
  },
  onboardingEmoji: { fontSize: 26, width: 32, textAlign: "center" },
  onboardingTitle: { color: c.navy, fontSize: 16.5, fontFamily: fonts.bold },
  onboardingNext: {
    color: c.charcoalMuted,
    fontSize: 14.5,
    fontFamily: fonts.regular,
    marginTop: 2,
  },
  onboardingCta: { color: c.violet, fontSize: 15, fontFamily: fonts.semibold },
  onboardingCount: {
    color: c.charcoalSubtle,
    fontSize: 12,
    fontFamily: fonts.regular,
  },
  card: {
    borderRadius: 18,
    shadowColor: palette.navy[900],
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
  },
  cardSurface: {
    backgroundColor: c.bg,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: c.border,
    overflow: "hidden",
  },
  choiceStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 9,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
    backgroundColor: c.violetSubtle,
  },
  choiceStripLabel: {
    fontSize: 13,
    fontFamily: fonts.bold,
    color: c.violetSolid,
    letterSpacing: 0.2,
  },
  choiceStripCount: {
    fontSize: 12.5,
    fontFamily: fonts.medium,
    color: c.violet,
  },
  choiceRowDivider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  cardBody: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.bg,
  },
  cardBodyMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 20,
    paddingLeft: 22,
    paddingRight: 22,
  },
  // With the archive × after it, the row's own right padding shrinks so the
  // verb and the × sit together, like a wonder row's verb and ×.
  cardBodyMainWithArchive: { paddingRight: 6 },
  // The × keeps its 40pt target and sits 12pt off the card's edge.
  rowArchive: { flexShrink: 0, marginRight: 12 },
  cardPressed: { backgroundColor: c.gray50 },
  cardLeft: { flex: 1, minWidth: 0, gap: 7 },
  // A plate row's fixed emoji lead column + its text stack.
  leadRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 10,
  },
  leadEmoji: { width: 22, fontSize: 18, lineHeight: 26, textAlign: "center" as const },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  cardTitle: {
    flex: 1,
    fontSize: 19,
    fontFamily: fonts.semibold,
    color: c.navy,
  },
  cardMeta: { fontSize: 14.5, fontFamily: fonts.semibold, color: c.fgMuted },
  cardContext: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: fonts.regular,
    color: c.charcoalMuted,
  },
  cardSub: { fontSize: 13.5, fontFamily: fonts.regular, color: c.charcoalSubtle },
  // "The turn, not the bell" — a calm violet tint, distinct from the
  // ordinary charcoal metadata line (never red, never urgent).
  cardSubRoomTurn: { fontSize: 13.5, fontFamily: fonts.regular, color: c.violet },
  // Overdue homework subline (web parity) — the same orange as the due pill,
  // never red. A nudge, not a hazard.
  sectionActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  sectionCount: { fontSize: 13, fontFamily: fonts.medium, color: c.charcoalMuted },
  ctaWrap: { minWidth: 60, alignItems: "flex-end" },
  open: { fontSize: 16, fontFamily: fonts.semibold, color: c.violet },
  // ── Homework rows (Now tab) ───────────────────────────────────────────
  hwListRowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 8,
  },
  // Fixed width so every row's text starts on the same edge, emoji or not.
  hwListEmoji: { width: 22, fontSize: 18, lineHeight: 22, textAlign: "center" as const },
  hwDueTodayTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontFamily: fonts.semibold,
    color: c.navy,
  },
  hwDueTodayMeta: {
    fontSize: 13,
    fontFamily: fonts.medium,
    color: c.charcoalMuted,
  },
  // The one wrapper the shared DueChip needs on native: RN stretches a child
  // to the cross axis, so without this the pill would span the whole row.
  dueChipWrap: { alignSelf: "flex-start" as const },
  // ── Homework card shell (Now tab) ───────────────────────────────────────────────
  hwListCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.gray200,
    backgroundColor: c.bg,
    overflow: "hidden" as const,
  },
  hwListGroupDivided: { borderTopWidth: 1, borderTopColor: c.gray100 },
  hwListGroupHeading: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 2,
    fontSize: 13,
    fontFamily: fonts.bold,
    color: c.charcoalMuted,
  },
  // ── Homework section (Now tab) ────────────────────────────────────────
  hwSectionRange: { fontSize: 13, fontFamily: fonts.medium, color: c.charcoalMuted },
  // The pill + CTA cluster, centered on the title's first line (lineHeight
  // 22), with a fixed CTA slot so every row's pill lines up.
  hwRowTrail: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 10,
    height: 22,
  },
  hwCtaSlot: { width: 96, alignItems: "flex-end" as const },
  hwListRow: {
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    justifyContent: "space-between" as const,
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 18,
  },
  // ── Tab row chrome ──────────────────────────────────────────────────
  headerTitleText: {
    fontSize: 17,
    fontFamily: fonts.semibold,
    color: c.navy,
  },
  birthdayBanner: {
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.violetSubtle,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  birthdayBannerText: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: fonts.bold,
    color: c.violetSolid,
  },
  noSchoolBanner: {
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.bg,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  noSchoolTitle: {
    fontSize: 15,
    fontFamily: fonts.bold,
    color: c.navy,
  },
  noSchoolLabel: {
    fontSize: 13,
    fontFamily: fonts.medium,
    color: c.charcoalMuted,
    marginTop: 2,
  },
  // ── Quests trace (subject/other tabs) ─────────────────────────────────
  });
}
