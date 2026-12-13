"use client";

/**
 * The Apps tab (plan §6.2) — the app-centric home for External Apps, and now
 * the primary entry point for granting them (the scholar profile is demoted to
 * a read-only provenance view, §6.4). Reachable by any staff role that can
 * grant — teacher / admin / operations staff (plan §10) — so it lives on the teacher
 * dashboard, not inside /admin.
 *
 * Each app row shows its live audiences as removable chips (click the × to
 * un-assign the whole grant — the tile then disappears for everyone it covered)
 * plus a facepile of scholars who have it as a one-off direct add. Clicking the
 * row opens the Enable dialog (§6.1); "New app" adds a catalog row from a name
 * + URL.
 *
 * Apps scholars built sit in the same list (review/teacher-apps-scholar-rows-
 * options.html, Option 2): "All" means all, so they appear beside catalog apps
 * with a Scholar tag, and By scholars shows only them, as the same rows.
 * Teachers see them; operations staff hold no scholar records and don't.
 * Each shows its newest snapshot and a building / playing time bar, all bars
 * on one scale (AppTimeBar.tsx), last 7 days or all time.
 * By scholars can also rank them by time played in that window ("Most
 * played"; useMostPlayedApps).
 * Clicking one opens its details drawer (ScholarAppDrawer): its time, its
 * learning contract, and a way to ask Rabbithole about it. A teacher can
 * publish one to other scholars (convex/publishedApps.ts): Publish copies it
 * into a launcher tile and opens the Enable drawer on it; Publish latest
 * refreshes that copy after the builder changes the app.
 *
 * The kind tab lives in `?tab=` beside the scope's `?scope=` / `?scholar=`, so
 * a reload, Back from an app, or a shared link lands on the same tab.
 *
 * The launcher union is resolved at read time (convex/scholarApps.ts), so a
 * grant here is followed as membership churns — never fanned out per scholar.
 */

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useAction,
  useMutation,
  usePaginatedQuery,
} from "convex/react";
import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  Input,
  SimpleGrid,
  Spinner,
  Stack,
  Text,
  VStack,
} from "@chakra-ui/react";
import { Plus, AppWindow, Timer } from "@phosphor-icons/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ScholarBuiltApp } from "@/convex/scholarBuiltApps";
import { Surface } from "@/components/ui/Surface";
import {
  AppAccessDrawer,
  type AppAccessTarget,
} from "@/components/AppAccessDrawer";
import { FieldSelect } from "@/components/ui/FieldSelect";
import { GiveNowDialog } from "@/components/GiveNowDialog";
import { LiveFocusBar } from "@/components/LiveFocusBar";
import {
  AppTileEditorDialog,
  AppTileFields,
  type AppTileDraft,
} from "@/components/AppTileEditor";
import { toaster } from "@/lib/toaster";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isTeacherRole } from "@/convex/lib/roles";
import { serverErrorMessage } from "@/lib/serverErrorMessage";
import { ContextTabs } from "@/components/ui/ContextTabs";
import type { ExternalAppKind } from "@/shared/appKind";
import { ScholarScopePicker } from "@/components/ScholarScopePicker";
import { EmptyState } from "@/components/ui/EmptyState";
import { useArchiveAppConfirm } from "@/components/TeacherArchivedApp";
import { useAppsScope } from "@/components/teacherApps/useAppsScope";
import { TimedAccessChip } from "@/components/teacherApps/TimedAccessChip";
import { AppGalleryCard } from "@/components/teacherApps/AppGalleryCard";
import {
  ArchivedCatalogRow,
  CatalogRow,
  ReachLine,
  ScholarAppRow,
  type PublishAction,
  editedLabel,
  type AppRow,
} from "@/components/teacherApps/AppListRows";
import { ScholarAppDrawer } from "@/components/teacherApps/ScholarAppDrawer";
import { useMostPlayedApps } from "@/components/teacherApps/useMostPlayedApps";
import {
  AppTimeBarsCaption,
  AppTimeBarsProvider,
} from "@/components/teacherApps/AppTimeBar";
import type { AppTimeWindow } from "@/components/teacherApps/appTime";
import {
  appListItems,
  sortCatalog,
  type AppSort,
  type ListItem as AppListItem,
} from "@/components/teacherApps/appListOrder";
import { useNow } from "@/hooks/useNow";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";
import { TEACHER_ARCHIVE_COPY } from "@/shared/teacherArchive";

type KindFilter = "all" | ExternalAppKind | "scholar" | "archived";

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "web", label: "Web" },
  { value: "custom", label: "Custom" },
  { value: "native", label: "Native iPad" },
  { value: "scholar", label: "By scholars" },
  { value: "archived", label: "Archived" },
];

// One sentence-case line per empty filtered view (no CTA).
const KIND_EMPTY_LINE: Record<Exclude<KindFilter, "all">, string> = {
  web: "No web apps yet.",
  custom: "No custom apps yet.",
  native: "No native iPad apps yet.",
  scholar: "No scholar-built apps yet.",
  archived: "No archived apps.",
};

type ContractFilter = "all" | "with" | "without";

const SORT_OPTIONS: { value: AppSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "edited", label: "Last edited" },
  // By scholars only: catalog apps record no play time.
  { value: "played", label: "Most played" },
];

const CONTRACT_OPTIONS: { value: ContractFilter; label: string }[] = [
  { value: "all", label: "Any learning contract" },
  { value: "with", label: "With learning contract" },
  { value: "without", label: "Without learning contract" },
];

function matchesContract(has: boolean, filter: ContractFilter): boolean {
  return filter === "all" || has === (filter === "with");
}

function isKindFilter(value: string | null): value is KindFilter {
  return KIND_FILTERS.some((f) => f.value === value);
}

// Scholar-built rows arrive a page at a time (scholarBuiltApps.listForScholars
// is paginated and index-bounded); catalog rows always come whole.
const SCHOLAR_PAGE = 30;

type ListItem = AppListItem<AppRow, ScholarBuiltApp>;

export default function TeacherAppsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useCurrentUser();
  const isTeacher = isTeacherRole(user?.role);
  // The scholar scope (review/teacher-apps-v2-sketch.html §4), kept in the URL.
  const scope = useAppsScope();
  // Minute-rounded clock for the timed-access windows (T11): the query re-runs
  // once a minute, and useSmoothedQuery keeps the list on screen meanwhile.
  const now = Math.floor(useNow(60_000) / 60_000) * 60_000;
  // The same clock floored to the hour, for each scholar app's time: a row's
  // read then re-runs once an hour, not once a minute.
  const hourNow = Math.floor(now / 3_600_000) * 3_600_000;
  const scopeKey = scope.isWholePool
    ? "pool"
    : [...scope.scholarIds].sort().join(",");
  const apps = useSmoothedQuery(
    api.appAudiences.listAppsWithAudiences,
    scope.isLoading
      ? "skip"
      : {
          includeArchived: true,
          now,
          ...(scope.isWholePool
            ? {}
            : { scholarIds: scope.scholarIds as Id<"users">[] }),
        },
    // The scope is the SUBJECT; `now` is only the clock. Switching between
    // already-loaded scopes must not leave the previous scope's apps, reach
    // and audience controls on screen under the new picker (TRA-424).
    { resetKey: scopeKey },
  ) as AppRow[] | undefined;
  const unassignAudience = useMutation(api.appAudiences.unassignAudience);
  const createCatalogApp = useMutation(api.externalApps.createCatalogApp);
  const setCatalogAppArchived = useMutation(
    api.externalApps.setCatalogAppArchived,
  );
  const restoreScholarApp = useMutation(api.sessions.restoreApp);
  const publishScholarApp = useAction(api.publishedApps.publish);
  const publishLatestScholarApp = useAction(api.publishedApps.publishLatest);
  // One archive dialog for the page: a row unmounts the moment its archive
  // lands, so a dialog inside the row would take the body lock down with it.
  const archiveScholarApp = useArchiveAppConfirm();

  const [enableApp, setEnableApp] = useState<AppAccessTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [focusApp, setFocusApp] = useState<{
    appId: Id<"externalApps">;
    name: string;
  } | null>(null);
  const [composeLink, setComposeLink] = useState(false);
  const [newTile, setNewTile] = useState<AppTileDraft>({ emoji: "", color: "" });
  const [tileApp, setTileApp] = useState<AppRow | null>(null);
  // The scholar app whose details drawer is open (a snapshot; the drawer
  // reads the live row below while it is still listed).
  const [detailApp, setDetailApp] = useState<ScholarBuiltApp | null>(null);
  // Which apps to list, kept in `?tab=` (absent for All). Replace, not push:
  // flipping tabs is not a step Back should walk through.
  const tabParam = searchParams.get("tab");
  const chosenFilter: KindFilter = isKindFilter(tabParam) ? tabParam : "all";
  const setKindFilter = (next: KindFilter) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "all") params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  // Order and the learning-contract narrowing. Catalog rows come whole and are
  // sorted and filtered here; scholar rows are paged by the server, so both
  // travel as arguments and a page still fills with matching apps.
  const [chosenSort, setSort] = useState<AppSort>("name");
  const [contractFilter, setContractFilter] = useState<ContractFilter>("all");
  // Which window the scholar rows' time bars measure.
  const [timeWindow, setTimeWindow] = useState<AppTimeWindow>("week");
  // By scholars is a teacher view: anyone else landing on ?tab=scholar sees All.
  const kindFilter: KindFilter =
    chosenFilter === "scholar" && !isTeacher ? "all" : chosenFilter;
  // "Most played" ranks scholar-built apps only, so it is offered on By
  // scholars alone; elsewhere the list falls back to Name, and returning to
  // By scholars brings it back.
  const sort: AppSort =
    chosenSort === "played" && kindFilter !== "scholar" ? "name" : chosenSort;
  const sortOptions =
    kindFilter === "scholar"
      ? SORT_OPTIONS
      : SORT_OPTIONS.filter((o) => o.value !== "played");
  const byPlay = sort === "played";

  const wantsScholarApps =
    isTeacher &&
    (kindFilter === "all" || kindFilter === "scholar" || kindFilter === "archived");
  const scholarApps = usePaginatedQuery(
    api.scholarBuiltApps.listForScholars,
    wantsScholarApps && !scope.isLoading
      ? {
          scholarIds: scope.scholarIds as Id<"users">[],
          archived: kindFilter === "archived",
          // Oldest walks the same index ascending. There is no index on edit
          // time, so Name and Last edited keep the newest-first walk.
          ...(sort === "oldest" ? { order: "asc" as const } : {}),
          ...(contractFilter === "all"
            ? {}
            : { learningContract: contractFilter }),
        }
      : "skip",
    { initialNumItems: SCHOLAR_PAGE },
  );
  const walked = wantsScholarApps ? scholarApps.results : [];
  // Under "Most played" the rows are ranked and paged by useMostPlayedApps.
  const mostPlayed = useMostPlayedApps({
    enabled: byPlay && wantsScholarApps && !scope.isLoading,
    scholarIds: scope.scholarIds as Id<"users">[],
    scopeKey,
    learningContract: contractFilter === "all" ? undefined : contractFilter,
    timeWindow,
    hourNow,
    walk: scholarApps,
    pageSize: SCHOLAR_PAGE,
    keepId: detailApp?.sessionId ?? null,
  });
  const scholarLoaded = byPlay ? mostPlayed.rows : walked;
  const scholarPending =
    wantsScholarApps &&
    (scholarApps.status === "LoadingFirstPage" ||
      (byPlay && mostPlayed.pending));
  const scholarMore = byPlay
    ? mostPlayed.more
    : wantsScholarApps &&
      (scholarApps.status === "CanLoadMore" ||
        scholarApps.status === "LoadingMore");
  // The drawer follows the listed row, so a publish shows its new state, and
  // closes when the row leaves the list (archived from another tab), rather
  // than offering Publish and Archive on an app that is gone.
  // Under "Most played" the app can move below the rows shown as times
  // change; the hook keeps its card while it is anywhere in the list.
  const liveDetailApp = !detailApp
    ? null
    : byPlay
      ? mostPlayed.kept === undefined
        ? detailApp
        : mostPlayed.kept
      : (walked.find((a) => a.sessionId === detailApp.sessionId) ?? null);

  const guarded = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toaster.error({
        title: serverErrorMessage(err, "Something went wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnassign = (row: AppRow, aud: AppRow["audiences"][number]) => {
    // Narrowed to a few scholars, a group chip still removes the whole
    // group's grant: say who loses the tile before doing it.
    if (scope.scopeLabel) {
      const who =
        aud.audienceKind === "institution"
          ? "every scholar at the school"
          : `everyone in ${aud.label}`;
      if (
        !window.confirm(
          `Remove ${row.name} from ${aud.audienceKind === "institution" ? "the school" : aud.label}? This removes it for ${who}, not just ${scope.scopeLabel}.`,
        )
      ) {
        return;
      }
    }
    return guarded(async () => {
      await unassignAudience({
        appId: row._id,
        audienceKind: aud.audienceKind,
        audienceId: aud.audienceId,
      });
      toaster.success({
        title: `${row.name} · removed ${aud.label}`,
        description: "The tile is gone for everyone that grant covered.",
      });
    });
  };

  const handleCreate = () =>
    guarded(async () => {
      const name = newName.trim();
      const webUrl = newUrl.trim();
      if (!name || !webUrl) throw new Error("Enter a name and a URL");
      // Teachers add web apps only. A managed iPad entry additionally needs the
      // app installed and licensed on the device fleet, so it is provisioned
      // server-side rather than typed in here.
      await createCatalogApp({
        name,
        webUrl,
        ...(newTile.emoji ? { iconEmoji: newTile.emoji } : {}),
        ...(newTile.color ? { color: newTile.color } : {}),
      });
      setNewName("");
      setNewUrl("");
      setNewTile({ emoji: "", color: "" });
      setShowNew(false);
    });

  // Archive, not delete: the app moves to the Archived filter, where Restore
  // brings it back with its grants intact.
  const handleArchive = (row: AppRow) => {
    const inUse = row.audiences.length > 0 || row.directScholarCount > 0;
    const warning = inUse
      ? `Archive ${row.name}? It's enabled for scholars, and the tile will disappear from their home launchers until you restore it.`
      : `Archive ${row.name}? You can restore it from Archived.`;
    if (!window.confirm(warning)) return;
    return guarded(async () => {
      await setCatalogAppArchived({ appId: row._id, archived: true });
      toaster.success({
        title: `${row.name} archived`,
        description: "Restore it from Archived.",
      });
    });
  };

  const handleRestore = (row: AppRow) =>
    guarded(async () => {
      await setCatalogAppArchived({ appId: row._id, archived: false });
      toaster.success({ title: `${row.name} restored` });
    });

  const openPublished = (published: {
    externalAppId: Id<"externalApps">;
    name: string;
    webUrl: string;
  }) =>
    setEnableApp({
      _id: published.externalAppId,
      name: published.name,
      webUrl: published.webUrl,
      credentialSource: null,
    });

  // Publish copies the app into its own tile and lands in the Enable drawer
  // to pick who gets it; Publish latest replaces that copy in place.
  const handlePublish = (app: ScholarBuiltApp, action: PublishAction) => {
    if (action === "manage" && app.published) {
      openPublished(app.published);
      return;
    }
    return guarded(async () => {
      if (action === "publishLatest" && app.published) {
        const { updated } = await publishLatestScholarApp({
          customAppId: app.published.customAppId,
        });
        toaster.success({
          title: updated
            ? `Published the latest ${app.published.name}`
            : `${app.published.name} is already up to date`,
          description: updated
            ? "Everyone who has it gets this version next time they open it."
            : undefined,
        });
        return;
      }
      const published = await publishScholarApp({ sessionId: app.sessionId });
      toaster.success({
        title: `${published.name} published`,
        description: "Choose who gets it.",
      });
      openPublished(published);
    });
  };

  const handleRestoreScholarApp = (app: ScholarBuiltApp) =>
    guarded(async () => {
      await restoreScholarApp({ id: app.sessionId });
      toaster.success({ title: TEACHER_ARCHIVE_COPY.restoredToast });
    });

  const targetFor = (row: AppRow): AppAccessTarget => ({
    _id: row._id,
    name: row.name,
    webUrl: row.webUrl,
    nativeUrlScheme: row.nativeUrlScheme,
    credentialSource: row.credentialSource,
    managedNativeAppKey: row.managedNativeAppKey,
  });

  const renderRow = (item: ListItem) => {
    if (item.kind === "scholar") {
      const app = item.app;
      return (
        <ScholarAppRow
          key={app.sessionId}
          app={app}
          busy={busy}
          hourNow={hourNow}
          onOpen={() => setDetailApp(app)}
          onArchive={() => archiveScholarApp.open(app.title, app.sessionId)}
          onRestore={() => void handleRestoreScholarApp(app)}
          onPublish={(action) => void handlePublish(app, action)}
        />
      );
    }
    const row = item.row;
    return row.archived ? (
      <ArchivedCatalogRow
        key={row._id}
        row={row}
        busy={busy}
        onRestore={() => void handleRestore(row)}
      />
    ) : (
      <CatalogRow
        key={row._id}
        row={row}
        now={now}
        busy={busy}
        onOpen={() => setEnableApp(targetFor(row))}
        onTile={() => setTileApp(row)}
        onFocus={() => setFocusApp({ appId: row._id, name: row.name })}
        onArchive={() => void handleArchive(row)}
        onUnassign={(aud) => void handleUnassign(row, aud)}
      />
    );
  };

  const showMore = scholarMore ? (
    <Flex justify="center" mt={3}>
      <Button
        size="sm"
        variant="outline"
        colorPalette="violet"
        fontFamily="heading"
        loading={
          byPlay ? mostPlayed.loadingMore : scholarApps.status === "LoadingMore"
        }
        onClick={() =>
          byPlay ? mostPlayed.showMore() : scholarApps.loadMore(SCHOLAR_PAGE)
        }
      >
        Show more scholar apps
      </Button>
    </Flex>
  ) : null;

  const emptyLine =
    contractFilter !== "all"
      ? contractFilter === "with"
        ? "No apps here have a learning contract."
        : "Every app here has a learning contract."
      : kindFilter === "all"
      ? scope.scopeLabel
        ? `No apps reach ${scope.scopeLabel} yet.`
        : "No apps yet. Add one with “New app.”"
      : kindFilter === "scholar" && scope.scopeLabel
        ? `No apps from ${scope.scopeLabel} yet.`
        : KIND_EMPTY_LINE[kindFilter];

  const body = (() => {
    if (apps === undefined || (kindFilter === "scholar" && scholarPending)) {
      return (
        <HStack justify="center" py={12}>
          <Spinner color="violet.500" />
        </HStack>
      );
    }
    if (kindFilter === "custom") {
      const custom = sortCatalog(
        apps.filter(
          (row) =>
            !row.archived &&
            row.appKind === "custom" &&
            matchesContract(row.hasLearningContract, contractFilter),
        ),
        sort,
      );
      if (custom.length === 0) {
        return (
          <Surface p={8}>
            <EmptyState title={emptyLine} />
          </Surface>
        );
      }
      return (
        <SimpleGrid templateColumns="repeat(auto-fill, minmax(220px, 1fr))" gap={3.5}>
          {custom.map((row) => (
            <AppGalleryCard
              key={row._id}
              name={row.name}
              screenshotUrl={row.screenshotUrl}
              iconUrl={row.iconUrl}
              iconEmoji={row.iconEmoji}
              color={row.color}
              overlay={
                row.timed ? (
                  <TimedAccessChip
                    window={row.timed}
                    now={now}
                    withAudience={false}
                    onClick={() => setEnableApp(targetFor(row))}
                  />
                ) : undefined
              }
              actions={
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    colorPalette="violet"
                    fontFamily="heading"
                    onClick={() => setEnableApp(targetFor(row))}
                  >
                    Edit
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    colorPalette="gray"
                    fontFamily="heading"
                    disabled={busy}
                    onClick={() => void handleArchive(row)}
                  >
                    Archive
                  </Button>
                </>
              }
            >
              <ReachLine row={row} />
              <GalleryFacts
                edited={editedLabel(row.lastEditedAt)}
                learningContract={row.hasLearningContract}
              />
            </AppGalleryCard>
          ))}
        </SimpleGrid>
      );
    }
    // By scholars lists the same scholar rows All does, with no catalog.
    const catalog =
      kindFilter === "scholar"
        ? []
        : apps.filter(
            (row) =>
              (kindFilter === "archived"
                ? row.archived
                : !row.archived &&
                  (kindFilter === "all" || row.appKind === kindFilter)) &&
              matchesContract(row.hasLearningContract, contractFilter),
          );
    // Catalog in the chosen sort, then scholar-built apps in server order
    // (appListOrder.ts), so "Show more" only appends at the bottom. Under
    // "Most played" (By scholars, no catalog) they come ranked instead.
    const items: ListItem[] = appListItems(
      catalog,
      kindFilter === "all" || kindFilter === "archived" || kindFilter === "scholar"
        ? scholarLoaded
        : [],
      sort,
    );
    if (items.length === 0 && !scholarMore && !scholarPending) {
      return (
        <Surface p={8}>
          <EmptyState
            title={emptyLine}
            hint={
              kindFilter === "scholar" && contractFilter === "all"
                ? "Apps scholars build in Quests, app activities and free builds show up here."
                : undefined
            }
          />
        </Surface>
      );
    }
    // The bars' caption, only above a list that has a bar in it.
    const hasTimeBars = items.some(
      (item) => item.kind === "scholar" && item.app.archivedAt === null,
    );
    return (
      <>
        <Surface p={0} overflow="hidden">
          {hasTimeBars && (
            <AppTimeBarsCaption
              timeWindow={timeWindow}
              onWindowChange={setTimeWindow}
            />
          )}
          <VStack gap={0} align="stretch">
            {items.map(renderRow)}
            {scholarPending && (
              <HStack
                gap={2}
                px={4}
                py={3}
                color="charcoal.400"
                borderTopWidth={items.length > 0 ? "1px" : 0}
                borderColor="gray.100"
              >
                <Spinner size="xs" color="violet.500" />
                <Text fontSize="sm" fontFamily="body">
                  Loading apps scholars built&hellip;
                </Text>
              </HStack>
            )}
          </VStack>
        </Surface>
        {showMore}
      </>
    );
  })();

  return (
    <Box flex={1} h="full" overflowY="auto" bg="gray.50">
      {/* Wide enough for a row's name, builder, time bar and actions side by
          side without the time squeezing the names. */}
      <Box maxW="6xl" mx="auto" px={{ base: 4, md: 8 }} py={8}>
        <Flex justify="space-between" align="flex-start" mb={6} gap={4} wrap="wrap">
          <Stack gap={1}>
            <HStack gap={2}>
              <Box color="violet.500">
                <AppWindow weight="duotone" size={24} />
              </Box>
              <Heading
                size="lg"
                color="navy.500"
                fontFamily="heading"
                fontWeight="700"
              >
                Apps
              </Heading>
            </HStack>
            <Text fontSize="sm" color="charcoal.400" fontFamily="body">
              {isTeacher
                ? "Apps on scholars’ launchers and apps they built"
                : "Standing apps on scholars’ home launchers"}
            </Text>
          </Stack>
          <HStack gap={2} flexShrink={0}>
            {/* Ad-hoc push: a video or web page doesn't need a catalog entry
                to go in front of scholars for the next twenty minutes. */}
            <Button
              size="sm"
              variant="outline"
              colorPalette="violet"
              fontFamily="heading"
              onClick={() => setComposeLink(true)}
            >
              <Timer style={{ marginRight: 4 }} size={14} /> Give a link
            </Button>
            <Button
              size="sm"
              colorPalette="violet"
              fontFamily="heading"
              onClick={() => setShowNew((v) => !v)}
            >
              <Plus style={{ marginRight: 4 }} /> New app
            </Button>
          </HStack>
        </Flex>

        <LiveFocusBar />

        {/* New app inline form */}
        {showNew && (
          <Surface p={4} mb={4}>
            <Stack gap={2}>
              <Text
                fontSize="xs"
                color="charcoal.500"
                fontFamily="heading"
                fontWeight="600"
              >
                Add a web app
              </Text>
              <Input
                size="sm"
                placeholder="App name (e.g. TypingClub)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                fontFamily="body"
                bg="white"
              />
              <Input
                size="sm"
                placeholder="https://…"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                fontFamily="body"
                bg="white"
              />
              <Text fontSize="xs" color="charcoal.400" fontFamily="body">
                This adds a web app, which opens in the browser on every device.
                Managed iPad apps are set up by the school&rsquo;s device admin,
                because the app has to be installed and licensed on the iPads
                first.
              </Text>
              <Box borderTopWidth="1px" borderColor="gray.100" pt={3}>
                <AppTileFields
                  name={newName}
                  draft={newTile}
                  onChange={setNewTile}
                />
              </Box>
              <HStack gap={2} justify="flex-end">
                <Button
                  size="xs"
                  variant="ghost"
                  fontFamily="heading"
                  onClick={() => {
                    setShowNew(false);
                    setNewName("");
                    setNewUrl("");
                    setNewTile({ emoji: "", color: "" });
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="xs"
                  colorPalette="violet"
                  fontFamily="heading"
                  disabled={busy || !newName.trim() || !newUrl.trim()}
                  onClick={() => void handleCreate()}
                >
                  Create
                </Button>
              </HStack>
            </Stack>
          </Surface>
        )}

        <Flex gap={3} align="center" wrap="wrap" mb={3}>
          <ScholarScopePicker
            groups={scope.groups}
            scopeKey={scope.scopeKey}
            hasMine={scope.hasMine}
            onSelectScope={scope.selectScope}
            visibleScholarIds={scope.visibleScholarIds}
            scopedScholarIds={scope.scopedScholarIds}
            focusScholar={scope.focusScholar}
            onFocusScholar={scope.focus}
          />
          {scope.truncatedTo !== null && (
            <Text fontSize="sm" color="charcoal.400" fontFamily="body">
              Showing the first {scope.truncatedTo} scholars
            </Text>
          )}
        </Flex>
        <Flex mb={3} gap={2} align="center" wrap="wrap">
          {/* Six tabs outgrow a phone: the strip scrolls sideways there
              instead of clipping Archived. */}
          <Box maxW="full" overflowX="auto">
            <ContextTabs<KindFilter>
              ariaLabel="Filter apps by kind"
              value={kindFilter}
              onChange={setKindFilter}
              items={isTeacher ? KIND_FILTERS : KIND_FILTERS.filter((f) => f.value !== "scholar")}
            />
          </Box>
          <HStack gap={2} ml={{ md: "auto" }}>
            <FieldSelect
              value={contractFilter}
              onChange={(v) => setContractFilter(v as ContractFilter)}
              w="auto"
              fieldProps={{ "aria-label": "Learning contract", fontSize: "sm" }}
            >
              {CONTRACT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              value={sort}
              onChange={(v) => setSort(v as AppSort)}
              w="auto"
              fieldProps={{ "aria-label": "Sort", fontSize: "sm" }}
            >
              {sortOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </FieldSelect>
          </HStack>
        </Flex>

        <AppTimeBarsProvider timeWindow={timeWindow}>{body}</AppTimeBarsProvider>
      </Box>

      <AppAccessDrawer
        open={enableApp !== null}
        onClose={() => setEnableApp(null)}
        app={enableApp}
      />
      <GiveNowDialog
        open={composeLink}
        onClose={() => setComposeLink(false)}
        composeLink
        target={null}
        targetTitle=""
      />
      <GiveNowDialog
        open={focusApp !== null}
        onClose={() => setFocusApp(null)}
        target={
          focusApp
            ? { kind: "app", externalAppId: focusApp.appId }
            : null
        }
        targetTitle={focusApp?.name ?? ""}
      />

      <ScholarAppDrawer
        app={liveDetailApp}
        hourNow={hourNow}
        busy={busy}
        onClose={() => setDetailApp(null)}
        onPublish={(app, action) => void handlePublish(app, action)}
        onArchive={(app) => archiveScholarApp.open(app.title, app.sessionId)}
      />
      <AppTileEditorDialog app={tileApp} onClose={() => setTileApp(null)} />
      {archiveScholarApp.dialog}
    </Box>
  );
}

/** A gallery card's edit time and learning-contract fact, on one quiet line;
 *  nothing when it has neither. */
function GalleryFacts({
  edited,
  learningContract,
}: {
  edited: string | null;
  learningContract: boolean;
}) {
  const parts = [edited, learningContract ? "Learning contract" : null].filter(
    Boolean,
  );
  if (parts.length === 0) return null;
  return (
    <Text fontSize="xs" color="charcoal.400" fontFamily="body" lineClamp={1}>
      {parts.join(" · ")}
    </Text>
  );
}
