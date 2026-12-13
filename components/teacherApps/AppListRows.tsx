"use client";

/**
 * The rows of the teacher Apps list (/teacher/apps): catalog apps, the apps
 * scholars built, and both kinds archived (review/teacher-apps-scholar-rows-
 * options.html, Option 2).
 *
 * ONE GRID FOR EVERY ROW. Each row is a `RowShell`: the same five columns
 * (tile · name · reach · time · actions) from the same template, and the
 * actions are fixed-width slots (preview · primary · archive · chevron), so
 * "Give" and "Open" occupy the same box and Archive and the chevron line up
 * down the list whatever kind of row they sit on. A row that has nothing for
 * a slot or a column (a catalog app has no time) leaves it empty rather than
 * letting its neighbours shift. The tile column is wide enough for a scholar
 * app's 4:3 snapshot, and a catalog app's square launcher tile sits centred
 * in it.
 *
 * A catalog row is a pointer shortcut to the access drawer and a scholar row
 * one to its details drawer (ScholarAppDrawer); neither is a control, because
 * both hold real buttons and a control nested in a control makes every child
 * activation ambiguous for the keyboard. The chevron is the focusable twin of
 * the click.
 */

import type { ReactNode } from "react";
import NextLink from "next/link";
import {
  Box,
  Button,
  Flex,
  HStack,
  Image,
  Portal,
  Stack,
  Text,
  Tooltip,
  chakra,
} from "@chakra-ui/react";
import { CaretRight, Eye, Plus, Timer, X } from "@phosphor-icons/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { AppTimedWindow } from "@/convex/appAudiences";
import type { ScholarBuiltApp } from "@/convex/scholarBuiltApps";
import type { ManagedNativeAppKey } from "@/convex/lib/managedNativeApps";
import type { ExternalAppKind } from "@/shared/appKind";
import { appLaunchSummary, domainOf } from "@/components/AppAccessDrawer";
import { AppPreviewButton } from "@/components/AppPreviewButton";
import { Avatar } from "@/components/Avatar";
import {
  ScholarFacepile,
  type FacepileScholar,
} from "@/components/ScholarFacepile";
import { AppTileIcon } from "@/components/ui/AppTileIcon";
import { TimedAccessChip } from "@/components/teacherApps/TimedAccessChip";
import {
  AppTimeBar,
  useAppTimeWindow,
} from "@/components/teacherApps/AppTimeBar";
import { useScholarAppRow } from "@/components/teacherApps/useScholarAppDetail";
import { formatTimeAgo } from "@/lib/relativeTime";
import { TEACHER_ARCHIVE_COPY } from "@/shared/teacherArchive";

export type AppRow = {
  _id: Id<"externalApps">;
  name: string;
  webUrl: string;
  nativeUrlScheme: string | null;
  iconUrl: string | null;
  iconEmoji: string | null;
  color: string | null;
  credentialSource: "scholarApp" | "libraryCard" | null;
  defaultForNewScholars: boolean;
  managedNativeAppKey: ManagedNativeAppKey | null;
  appKind: ExternalAppKind;
  archived: boolean;
  timed: AppTimedWindow | null;
  screenshotUrl: string | null;
  /** When the catalog row was added. */
  createdAt: number;
  /** A custom app's last HTML edit (customApps.updatedAt); null for web and
   *  native apps, which record no edit. */
  lastEditedAt: number | null;
  /** An un-archived activity coaches with this app under a buildContract. */
  hasLearningContract: boolean;
  audiences: {
    grantId: Id<"appAudiences">;
    audienceKind: "group" | "institution";
    audienceId: string;
    enabled: boolean;
    label: string;
    emoji: string | null;
    memberCount: number;
  }[];
  directScholarCount: number;
  directFacepile: FacepileScholar[];
};

export function launchSummary(row: AppRow): string {
  return appLaunchSummary({
    _id: row._id,
    name: row.name,
    webUrl: row.webUrl,
    credentialSource: row.credentialSource,
    managedNativeAppKey: row.managedNativeAppKey,
  });
}

/** Where a scholar-built app came from, in one line under its name. */
export function scholarAppSource(app: ScholarBuiltApp): string {
  if (app.fromStarter) {
    const whose = app.fromStarter.teacherName
      ? `${app.fromStarter.teacherName}’s`
      : "a teacher’s";
    return `From ${whose} “${app.fromStarter.starterName}” starter${
      app.activityTitle ? ` · ${app.activityTitle}` : ""
    }`;
  }
  if (app.activityTitle) {
    return app.ownQuest ? `${app.activityTitle} · own Quest` : app.activityTitle;
  }
  return "Free build";
}

/** The "view as scholar" link for a scholar-built app. */
export function scholarAppHref(app: ScholarBuiltApp): string {
  return `/scholar/${app.sessionId}?remote=${app.builder.id}`;
}

// ── The shared grid ────────────────────────────────────────────────────────

/** A launcher tile (catalog apps, and scholar apps with no snapshot yet). */
const TILE = "42px";
/** A scholar app's snapshot: the BunnyPad's 4:3, at the tile's height. */
const SNAPSHOT_W = "56px";
const SNAPSHOT_H = "42px";
/** The tile column fits the wider of the two. */
const TILE_COL = SNAPSHOT_W;
/** The time column: a bar and its total. */
const TIME_COL = "168px";
const PREVIEW_SLOT = "28px";
const PRIMARY_SLOT = "116px";
const SECONDARY_SLOT = "96px";
const CHEVRON_SLOT = "28px";

function RowShell({
  tile,
  name,
  reach,
  time = null,
  actions,
  onClick,
  muted = false,
}: {
  tile: ReactNode;
  name: ReactNode;
  reach: ReactNode;
  /** The time bar; empty on catalog and archived rows. */
  time?: ReactNode;
  actions: ReactNode;
  onClick?: () => void;
  muted?: boolean;
}) {
  return (
    <Box
      display="grid"
      gridTemplateColumns={{
        base: `${TILE_COL} minmax(0, 1fr)`,
        md: `${TILE_COL} minmax(0, 1fr) minmax(0, 1.15fr) auto`,
        lg: `${TILE_COL} minmax(0, 1fr) minmax(0, 1.15fr) ${TIME_COL} auto`,
      }}
      columnGap={3}
      rowGap={2}
      alignItems="center"
      px={4}
      py={3.5}
      borderBottomWidth="1px"
      borderColor="gray.100"
      _last={{ borderBottomWidth: 0 }}
      cursor={onClick ? "pointer" : "default"}
      transition="background 0.12s"
      _hover={onClick ? { bg: "violet.50" } : undefined}
      onClick={onClick}
    >
      <Box
        justifySelf="center"
        filter={muted ? "grayscale(0.85)" : undefined}
        opacity={muted ? 0.6 : 1}
      >
        {tile}
      </Box>
      <Box minW={0}>{name}</Box>
      <Box minW={0} gridColumn={{ base: "2 / -1", md: "auto" }}>
        {reach}
      </Box>
      {/* Its own column from lg. Narrower, it drops to a line under the name
          (and, md, under the reach beside it), and only on a row that has
          time, so a catalog row grows no empty line. */}
      <Box
        minW={0}
        display={{ base: time ? "block" : "none", lg: "block" }}
        gridColumn={{ base: "2 / -1", md: "2 / 4", lg: "auto" }}
        gridRow={{ base: "auto", md: "2", lg: "auto" }}
      >
        {time}
      </Box>
      {/* On a narrow screen the actions take the whole row width, so the
          fixed slots fit a phone; they stay the same slots, so they still
          line up row to row. On md the time line sits under the row, so the
          actions are pinned to the first line. */}
      <Box
        gridColumn={{ base: "1 / -1", md: "4", lg: "auto" }}
        gridRow={{ base: "auto", md: "1", lg: "auto" }}
        justifySelf="start"
      >
        {actions}
      </Box>
    </Box>
  );
}

function RowActions({
  preview,
  primary,
  secondary,
  chevron,
}: {
  preview?: ReactNode;
  primary?: ReactNode;
  secondary?: ReactNode;
  chevron?: ReactNode;
}) {
  return (
    <HStack gap={1}>
      <Box w={PREVIEW_SLOT} flexShrink={0}>
        {preview}
      </Box>
      <Box w={PRIMARY_SLOT} flexShrink={0}>
        {primary}
      </Box>
      <Box w={SECONDARY_SLOT} flexShrink={0}>
        {secondary}
      </Box>
      <Box w={CHEVRON_SLOT} flexShrink={0}>
        {chevron}
      </Box>
    </HStack>
  );
}

const iconButtonStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "md",
  w: "28px",
  h: "28px",
  color: "charcoal.300",
  cursor: "pointer",
  _hover: { color: "violet.500", bg: "violet.50" },
  _focusVisible: {
    outline: "2px solid",
    outlineColor: "violet.400",
    outlineOffset: "2px",
  },
} as const;

function RowName({
  title,
  tag,
  subline,
  sublineTitle,
  muted = false,
}: {
  title: string;
  tag?: ReactNode;
  subline: string;
  sublineTitle?: string;
  muted?: boolean;
}) {
  return (
    <>
      {/* Tags wrap under a long name rather than squeezing it to a stub. */}
      <HStack gap={2} rowGap={1} minW={0} flexWrap="wrap">
        <Text
          fontSize="sm"
          fontFamily="heading"
          fontWeight="700"
          color={muted ? "charcoal.400" : "charcoal.500"}
          lineClamp={1}
          flexShrink={0}
          maxW="full"
        >
          {title}
        </Text>
        {tag}
      </HStack>
      <Text
        fontSize="2xs"
        color="charcoal.400"
        fontFamily="body"
        lineClamp={1}
        title={sublineTitle}
      >
        {subline}
      </Text>
    </>
  );
}

function Tag({
  tone,
  children,
}: {
  tone: "green" | "violet" | "gray";
  children: ReactNode;
}) {
  return (
    <Box
      as="span"
      flexShrink={0}
      fontSize="2xs"
      fontWeight="700"
      color={`${tone}.700`}
      bg={`${tone}.50`}
      borderRadius="4px"
      px={1.5}
      py={0.5}
    >
      {children}
    </Box>
  );
}

function SlotButton({
  children,
  onClick,
  disabled,
  ariaLabel,
  tone = "violet",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  tone?: "violet" | "gray";
}) {
  return (
    <Button
      size="xs"
      w="full"
      variant="outline"
      colorPalette={tone}
      fontFamily="heading"
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </Button>
  );
}

/** The tags after a row's name: each names a fact about the app, nothing
 *  decorative. "Learning contract" marks an app a coached activity steers with
 *  a buildContract (the filter's signal, shown where it applies). */
function NameTags({
  isDefault = false,
  scholar = false,
  learningContract,
}: {
  isDefault?: boolean;
  scholar?: boolean;
  learningContract: boolean;
}) {
  if (!isDefault && !scholar && !learningContract) return null;
  return (
    <HStack gap={1} flexShrink={0}>
      {isDefault && <Tag tone="green">Default</Tag>}
      {scholar && <Tag tone="violet">Scholar</Tag>}
      {learningContract && <Tag tone="gray">Learning contract</Tag>}
    </HStack>
  );
}

/** "Edited 3d ago" for a custom app; null for an app with no recorded edit. */
export function editedLabel(lastEditedAt: number | null): string | null {
  return lastEditedAt === null ? null : `Edited ${formatTimeAgo(lastEditedAt)}`;
}

// ── Catalog rows ───────────────────────────────────────────────────────────

export function CatalogRow({
  row,
  now,
  busy,
  onOpen,
  onTile,
  onFocus,
  onArchive,
  onUnassign,
}: {
  row: AppRow;
  now: number;
  busy: boolean;
  onOpen: () => void;
  onTile: () => void;
  onFocus: () => void;
  onArchive: () => void;
  onUnassign: (aud: AppRow["audiences"][number]) => void;
}) {
  const hasAssignments = row.audiences.length > 0 || row.directScholarCount > 0;
  return (
    <RowShell
      onClick={onOpen}
      tile={
        <chakra.button
          type="button"
          aria-label={`Change the ${row.name} tile`}
          title="Change the tile"
          display="block"
          borderRadius="12px"
          cursor="pointer"
          _focusVisible={{
            outline: "2px solid",
            outlineColor: "violet.400",
            outlineOffset: "2px",
          }}
          onClick={(e) => {
            e.stopPropagation();
            onTile();
          }}
        >
          <AppTileIcon
            name={row.name}
            iconUrl={row.iconUrl}
            iconEmoji={row.iconEmoji}
            color={row.color}
            boxSize={TILE}
            radius="12px"
            markFontSize="18px"
            imagePadding="6px"
            // The button it sits in is labeled "Change the <app> tile", and
            // the row names the app beside it.
            decorative
          />
        </chakra.button>
      }
      name={
        <RowName
          title={row.name}
          tag={
            <NameTags
              isDefault={row.defaultForNewScholars}
              learningContract={row.hasLearningContract}
            />
          }
          subline={[editedLabel(row.lastEditedAt), launchSummary(row)]
            .filter(Boolean)
            .join(" · ")}
          sublineTitle={
            row.managedNativeAppKey
              ? `The iPad unlocks the installed app temporarily, one app at a time, only while a scholar has access here. In a browser the tile opens ${domainOf(row.webUrl)} instead.`
              : undefined
          }
        />
      }
      reach={
        <Stack gap={1.5} align="flex-start">
          {hasAssignments ? (
            <HStack gap={2} flexWrap="wrap" align="center">
              {row.audiences.map((aud) => (
                <AudienceChip
                  key={aud.grantId}
                  aud={aud}
                  busy={busy}
                  onRemove={() => onUnassign(aud)}
                />
              ))}
              {row.directScholarCount > 0 && (
                <HStack gap={1.5} align="center">
                  <ScholarFacepile
                    scholars={row.directFacepile}
                    total={row.directScholarCount}
                    size="xs"
                    max={3}
                    showOverflow={false}
                  />
                  <Text
                    fontSize="2xs"
                    color="charcoal.400"
                    fontFamily="heading"
                    fontWeight="600"
                  >
                    Enabled for{" "}
                    {row.directScholarCount === 1 && row.directFacepile[0]?.name
                      ? row.directFacepile[0].name
                      : `${row.directScholarCount} scholar${row.directScholarCount === 1 ? "" : "s"}`}
                  </Text>
                </HStack>
              )}
            </HStack>
          ) : !row.timed ? (
            <HStack gap={1.5} align="center">
              <Flex
                w="24px"
                h="24px"
                borderRadius="full"
                bg="gray.100"
                color="charcoal.400"
                align="center"
                justify="center"
                flexShrink={0}
              >
                <Plus size={14} strokeWidth={2.5} />
              </Flex>
              <Text
                fontSize="2xs"
                color="charcoal.400"
                fontFamily="heading"
                fontWeight="600"
              >
                Enable for&hellip;
              </Text>
            </HStack>
          ) : null}
          {row.timed && (
            <TimedAccessChip window={row.timed} now={now} onClick={onOpen} />
          )}
        </Stack>
      }
      actions={
        <RowActions
          preview={
            <AppPreviewButton
              app={{
                name: row.name,
                webUrl: row.webUrl,
                nativeUrlScheme: row.nativeUrlScheme,
              }}
            />
          }
          primary={
            <SlotButton onClick={onFocus}>
              <Timer style={{ marginRight: 4 }} size={14} />
              Give
            </SlotButton>
          }
          secondary={
            <SlotButton
              tone="gray"
              disabled={busy}
              ariaLabel={`Archive ${row.name}`}
              onClick={onArchive}
            >
              Archive
            </SlotButton>
          }
          chevron={
            <chakra.button
              {...iconButtonStyle}
              type="button"
              aria-label={`Enable ${row.name} for scholars, groups, or school-wide`}
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
            >
              <CaretRight size={18} weight="bold" />
            </chakra.button>
          }
        />
      }
    />
  );
}

/** An archived catalog app: its tile, name, and Restore. It reaches no scholar
 *  while archived, so the reach column is empty. */
export function ArchivedCatalogRow({
  row,
  busy,
  onRestore,
}: {
  row: AppRow;
  busy: boolean;
  onRestore: () => void;
}) {
  return (
    <RowShell
      muted
      tile={
        <AppTileIcon
          name={row.name}
          iconUrl={row.iconUrl}
          iconEmoji={row.iconEmoji}
          color={row.color}
          boxSize={TILE}
          radius="12px"
          markFontSize="18px"
          imagePadding="6px"
          decorative
        />
      }
      name={<RowName title={row.name} subline={launchSummary(row)} muted />}
      reach={null}
      actions={
        <RowActions
          secondary={
            <SlotButton disabled={busy} onClick={onRestore}>
              Restore
            </SlotButton>
          }
        />
      }
    />
  );
}

// ── Scholar-built rows ─────────────────────────────────────────────────────

/** Publish a scholar's app to other scholars (convex/publishedApps.ts). The
 *  label is the published state: Publish → Published (opens who has it) →
 *  Publish latest once the builder changes the app since the last publish. */
export function PublishButton({
  app,
  busy,
  onPublish,
  w,
  size = "xs",
}: {
  app: ScholarBuiltApp;
  busy: boolean;
  onPublish: (action: PublishAction) => void;
  w?: string;
  /** xs in a row's fixed slot; sm in the drawer's action row. */
  size?: "xs" | "sm";
}) {
  const action: PublishAction = !app.published
    ? "publish"
    : app.published.current
      ? "manage"
      : "publishLatest";
  return (
    <Button
      size={size}
      w={w}
      variant={action === "publishLatest" ? "solid" : "outline"}
      colorPalette={action === "manage" ? "gray" : "violet"}
      fontFamily="heading"
      disabled={busy}
      aria-label={
        action === "manage"
          ? `Choose who has ${app.published?.name ?? app.title}`
          : undefined
      }
      onClick={(e) => {
        e.stopPropagation();
        onPublish(action);
      }}
    >
      {action === "publish"
        ? "Publish"
        : action === "manage"
          ? "Published"
          : "Publish latest"}
    </Button>
  );
}

export type PublishAction = "publish" | "publishLatest" | "manage";

/** "Open as the scholar sees it": the row's quiet icon link, the twin of a
 *  catalog row's Preview in the same slot. Same tab, like every remote view. */
function ScholarAppOpenLink({ app }: { app: ScholarBuiltApp }) {
  return (
    <Tooltip.Root openDelay={300} closeDelay={0}>
      <Tooltip.Trigger asChild>
        <chakra.a
          {...iconButtonStyle}
          asChild
          aria-label={`Open ${app.title} as ${app.builder.name} sees it`}
          onClick={(e) => e.stopPropagation()}
        >
          <NextLink href={scholarAppHref(app)}>
            <Eye size={16} weight="bold" />
          </NextLink>
        </chakra.a>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content maxW="220px" fontFamily="heading" fontSize="xs">
            Open as the scholar sees it
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

export function ScholarAppRow({
  app,
  busy,
  hourNow,
  onOpen,
  onArchive,
  onRestore,
  onPublish,
}: {
  app: ScholarBuiltApp;
  busy: boolean;
  /** The page clock floored to the hour, for the app's snapshot and time. */
  hourNow: number;
  /** Open the app's details drawer. */
  onOpen: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onPublish: (action: PublishAction) => void;
}) {
  const archived = app.archivedAt !== null;
  // The row's light read: the snapshot and the chosen window's time. The
  // drawer's full read (appDetail) runs only for the one app it shows.
  const timeWindow = useAppTimeWindow();
  const rowTime = useScholarAppRow(app.sessionId, hourNow, timeWindow);
  return (
    <RowShell
      muted={archived}
      onClick={archived ? undefined : onOpen}
      tile={<ScholarAppTile title={app.title} read={rowTime} />}
      name={
        <RowName
          title={app.title}
          tag={<NameTags scholar learningContract={app.hasLearningContract} />}
          subline={scholarAppSource(app)}
          muted={archived}
        />
      }
      reach={
        <HStack gap={1.5} align="center" minW={0}>
          <Avatar
            name={app.builder.name}
            src={app.builder.image ?? undefined}
            size="xs"
          />
          <Text
            fontSize="2xs"
            color="charcoal.400"
            fontFamily="heading"
            fontWeight="600"
            lineClamp={1}
            minW={0}
          >
            Built by {app.builder.name} ·{" "}
            {archived
              ? `archived ${new Date(app.archivedAt ?? 0).toLocaleDateString(
                  "en-US",
                  { month: "short", day: "numeric" },
                )}`
              : `edited ${formatTimeAgo(app.lastEditedAt)}`}
          </Text>
        </HStack>
      }
      time={
        !archived && rowTime ? (
          <AppTimeBar rowKey={app.sessionId} split={rowTime.time} />
        ) : null
      }
      actions={
        archived ? (
          <RowActions
            secondary={
              <SlotButton disabled={busy} onClick={onRestore}>
                {TEACHER_ARCHIVE_COPY.restoreAction}
              </SlotButton>
            }
          />
        ) : (
          <RowActions
            preview={<ScholarAppOpenLink app={app} />}
            // The row and the chevron open the details; the button slot is
            // the one action only this row can take.
            primary={
              <PublishButton
                app={app}
                busy={busy}
                onPublish={onPublish}
                w="full"
              />
            }
            secondary={
              <SlotButton
                tone="gray"
                ariaLabel={`Archive ${app.title}`}
                onClick={onArchive}
              >
                Archive
              </SlotButton>
            }
            chevron={
              <chakra.button
                {...iconButtonStyle}
                type="button"
                aria-label={`Details for ${app.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen();
                }}
              >
                <CaretRight size={18} weight="bold" />
              </chakra.button>
            }
          />
        )
      }
    />
  );
}

/** A scholar app's tile: its newest snapshot, else the letter tile it has
 *  always had. A blank box of the snapshot's size while the row's read loads. */
function ScholarAppTile({
  title,
  read,
}: {
  title: string;
  /** The row's read: undefined while loading, null when out of reach. */
  read: { snapshotUrl: string | null } | null | undefined;
}) {
  if (read === undefined) {
    return (
      <Box w={SNAPSHOT_W} h={SNAPSHOT_H} borderRadius="8px" bg="gray.100" />
    );
  }
  if (read?.snapshotUrl) {
    return (
      <Image
        src={read.snapshotUrl}
        // The row names the app beside it.
        alt=""
        display="block"
        w={SNAPSHOT_W}
        h={SNAPSHOT_H}
        objectFit="cover"
        borderRadius="8px"
        borderWidth="1px"
        borderColor="gray.200"
        bg="gray.50"
        loading="lazy"
        draggable={false}
      />
    );
  }
  return (
    <AppTileIcon
      name={title}
      boxSize={TILE}
      radius="12px"
      markFontSize="18px"
      imagePadding="6px"
      decorative
    />
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────────

/** Who a custom app reaches, in one line under its gallery card's name. */
export function ReachLine({ row }: { row: AppRow }) {
  const parts = row.audiences.map((aud) =>
    aud.audienceKind === "institution"
      ? "School-wide"
      : `${aud.emoji ? `${aud.emoji} ` : ""}${aud.label}`,
  );
  if (row.directScholarCount > 0) {
    parts.push(
      row.directScholarCount === 1 && row.directFacepile[0]?.name
        ? row.directFacepile[0].name
        : `${row.directScholarCount} scholars`,
    );
  }
  return (
    <HStack gap={1.5}>
      {row.directScholarCount > 0 && (
        <ScholarFacepile
          scholars={row.directFacepile}
          total={row.directScholarCount}
          size="2xs"
          max={3}
          showOverflow={false}
        />
      )}
      <Text fontSize="xs" color="charcoal.400" fontFamily="body" lineClamp={1}>
        {parts.length > 0 ? parts.join(" · ") : "Not enabled for anyone yet"}
      </Text>
    </HStack>
  );
}

/** A removable audience chip: a group (emoji + name) or a School-wide grant.
 *  A paused grant (enabled:false) reads muted. Click the × to un-assign. */
function AudienceChip({
  aud,
  busy,
  onRemove,
}: {
  aud: AppRow["audiences"][number];
  busy: boolean;
  onRemove: () => void;
}) {
  const school = aud.audienceKind === "institution";
  const paused = !aud.enabled;
  const label = school ? "School-wide" : aud.label;
  return (
    <HStack
      gap={1}
      fontSize="3xs"
      fontWeight="700"
      fontFamily="body"
      color={paused ? "charcoal.400" : school ? "violet.700" : "green.700"}
      bg={paused ? "gray.100" : school ? "violet.50" : "green.50"}
      borderRadius="full"
      pl={2}
      pr={1}
      py={0.5}
    >
      <Text>
        {!school && aud.emoji ? `${aud.emoji} ` : ""}
        {label}
        {paused ? " · paused" : ""}
      </Text>
      <chakra.button
        display="flex"
        alignItems="center"
        justifyContent="center"
        borderRadius="full"
        w="14px"
        h="14px"
        color="currentColor"
        opacity={busy ? 0.4 : 0.7}
        cursor={busy ? "not-allowed" : "pointer"}
        _hover={{ opacity: busy ? 0.4 : 1, bg: busy ? undefined : "blackAlpha.100" }}
        type="button"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          if (!busy) onRemove();
        }}
        aria-label={`Un-assign ${label}`}
      >
        <X size={9} weight="bold" />
      </chakra.button>
    </HStack>
  );
}
