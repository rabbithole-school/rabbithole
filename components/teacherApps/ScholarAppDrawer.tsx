"use client";

/**
 * The details drawer for an app a scholar built, opened from its row on the
 * teacher Apps page: its newest snapshot, who built it and where, how much
 * time it has had (building vs playing, this week and since time was first
 * counted, and day by day for two weeks), its activity's learning contract,
 * and the actions — open it as the scholar sees it, ask Rabbithole about it,
 * publish, archive. Same right-hand inspector as the catalog apps'
 * AppAccessDrawer.
 *
 * The Drawer root stays mounted and only `open` toggles (never a key on the
 * root: engineering-principles.md, "the body-lock leak"). An action that opens
 * another overlay — the Rabbithole dock, the archive confirm, the access
 * drawer a publish lands in — first closes this drawer and runs once its exit
 * finishes, so two overlays never hold the page at once.
 */

import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import NextLink from "next/link";
import {
  Box,
  Button,
  Drawer,
  Heading,
  HStack,
  IconButton,
  Image,
  Link,
  Portal,
  Spinner,
  Stack,
  Table,
  Text,
  chakra,
} from "@chakra-ui/react";
import { Eye, Robot, X } from "@phosphor-icons/react";
import type { ScholarAppDetail, ScholarBuiltApp } from "@/convex/scholarBuiltApps";
import { Avatar } from "@/components/Avatar";
import { useAideDockOptional } from "@/components/aide/AideDockProvider";
import { Field } from "@/components/nodeEditor/shared";
import {
  Legend,
  SvgWithHover,
  Swatch,
  WEB_CHART_THEME,
  dayKeyLabel,
  usePageTheme,
  useWidth,
} from "@/components/screenTime/ChartHost";
import { AppTileIcon } from "@/components/ui/AppTileIcon";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  PublishButton,
  editedLabel,
  scholarAppHref,
  scholarAppSource,
  type PublishAction,
} from "@/components/teacherApps/AppListRows";
import {
  daysChartMinutes,
  formatAppMinutes,
  formatAppTime,
  sinceColumnLabel,
  splitMinutes,
} from "@/components/teacherApps/appTime";
import { renderStackedDaysSvg } from "@/shared/screenTimeCharts";
import { useScholarAppDetail } from "@/components/teacherApps/useScholarAppDetail";
import { curriculumUnitHref } from "@/lib/curriculumHref";
import { TEACHER_ARCHIVE_COPY } from "@/shared/teacherArchive";

export function ScholarAppDrawer({
  app,
  hourNow,
  busy,
  onClose,
  onPublish,
  onArchive,
}: {
  /** The app to show; the drawer is open while it is set. */
  app: ScholarBuiltApp | null;
  /** The page clock floored to the hour (the row reads the same, so they
   *  share one subscription). */
  hourNow: number;
  busy: boolean;
  onClose: () => void;
  /** Both are handed the app, so a call that runs after the close (when the
   *  page has already cleared `app`) still knows which one. */
  onPublish: (app: ScholarBuiltApp, action: PublishAction) => void;
  onArchive: (app: ScholarBuiltApp) => void;
}) {
  // What to run once the close animation ends (see the header comment).
  const afterExit = useRef<(() => void) | null>(null);
  // The app on screen. It outlives `app` so the panel keeps its content while
  // it slides out, instead of going blank mid-animation (React's "storing
  // information from previous renders" pattern).
  const [shown, setShown] = useState<ScholarBuiltApp | null>(app);
  if (app !== null && app !== shown) setShown(app);
  const closeThen = (fn: () => void) => {
    afterExit.current = fn;
    onClose();
  };

  return (
    <Drawer.Root
      open={app !== null}
      onOpenChange={(d) => !d.open && onClose()}
      onExitComplete={() => {
        const fn = afterExit.current;
        afterExit.current = null;
        fn?.();
      }}
      placement="end"
      size="md"
    >
      <Portal>
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content
            display="flex"
            flexDirection="column"
            bg="white"
            pt="env(safe-area-inset-top)"
            pb="env(safe-area-inset-bottom)"
          >
            {shown ? (
              <ScholarAppDrawerInner
                key={shown.sessionId}
                app={shown}
                hourNow={hourNow}
                busy={busy}
                onClose={onClose}
                closeThen={closeThen}
                onPublish={onPublish}
                onArchive={onArchive}
              />
            ) : (
              <Box p={6} />
            )}
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
}

function ScholarAppDrawerInner({
  app,
  hourNow,
  busy,
  onClose,
  closeThen,
  onPublish,
  onArchive,
}: {
  app: ScholarBuiltApp;
  hourNow: number;
  busy: boolean;
  onClose: () => void;
  closeThen: (fn: () => void) => void;
  onPublish: (app: ScholarBuiltApp, action: PublishAction) => void;
  onArchive: (app: ScholarBuiltApp) => void;
}) {
  const aide = useAideDockOptional();
  const detail = useScholarAppDetail(app.sessionId, hourNow);

  // "Publish latest" only toasts, so the drawer stays; Publish and Published
  // land in the access drawer, so this one steps aside first.
  const publish = (action: PublishAction) =>
    action === "publishLatest"
      ? onPublish(app, action)
      : closeThen(() => onPublish(app, action));

  // Prefill only, never sent: the teacher finishes the question. The session
  // id is what the staff aide's get_session_transcript takes, and it returns
  // the app's code and its time.
  const askRabbithole = aide
    ? () =>
        closeThen(() =>
          aide.seedComposer(
            `About ${app.builder.name}’s app “${app.title}” (session ${app.sessionId}): `,
          ),
        )
    : null;

  return (
    <>
      <Drawer.Header
        borderBottom="1px solid"
        borderColor="gray.100"
        px={6}
        py={5}
        display="flex"
        alignItems="flex-start"
        gap={3}
      >
        {/* The letter tile stands in for a picture; with the large snapshot
            below it would only repeat the app, so it shows only without one. */}
        {detail !== undefined && !detail?.snapshotUrl && (
          <AppTileIcon
            name={app.title}
            boxSize="48px"
            radius="14px"
            markFontSize="20px"
            imagePadding="6px"
            decorative
          />
        )}
        <Stack gap={1} flex={1} minW={0}>
          <Drawer.Title asChild>
            <Heading
              size="md"
              color="navy.500"
              fontFamily="heading"
              fontWeight="700"
              lineClamp={2}
            >
              {app.title}
            </Heading>
          </Drawer.Title>
          <HStack gap={1.5} minW={0}>
            <Avatar
              name={app.builder.name}
              src={app.builder.image ?? undefined}
              size="2xs"
            />
            <Text
              fontSize="sm"
              color="charcoal.500"
              fontFamily="heading"
              fontWeight="600"
              lineClamp={1}
            >
              {app.builder.name}
            </Text>
          </HStack>
          <Text fontSize="xs" color="charcoal.400" fontFamily="body">
            {scholarAppSource(app)} · {editedLabel(app.lastEditedAt)}
          </Text>
        </Stack>
        <Drawer.CloseTrigger asChild>
          <IconButton
            aria-label="Close"
            size="sm"
            variant="ghost"
            color="charcoal.400"
            _hover={{ bg: "gray.100" }}
            flexShrink={0}
            onClick={onClose}
          >
            <X />
          </IconButton>
        </Drawer.CloseTrigger>
      </Drawer.Header>

      <Drawer.Body px={6} py={5} flex={1} overflowY="auto">
        <Stack gap={7}>
          {detail?.snapshotUrl && (
            <Image
              src={detail.snapshotUrl}
              alt={`The newest snapshot of ${app.title}`}
              display="block"
              w="full"
              aspectRatio={4 / 3}
              objectFit="cover"
              borderRadius="md"
              borderWidth="1px"
              borderColor="gray.200"
              bg="gray.50"
              draggable={false}
            />
          )}
          <HStack gap={2} flexWrap="wrap">
            <Button asChild size="sm" colorPalette="violet" fontFamily="heading">
              <NextLink
                href={scholarAppHref(app)}
                aria-label={`Open ${app.title} as ${app.builder.name} sees it`}
              >
                <Eye size={14} weight="bold" /> Open app
              </NextLink>
            </Button>
            {askRabbithole && (
              <Button
                size="sm"
                variant="outline"
                colorPalette="violet"
                fontFamily="heading"
                onClick={askRabbithole}
              >
                <Robot size={14} weight="duotone" /> Ask Rabbithole
              </Button>
            )}
            <PublishButton
              app={app}
              busy={busy}
              size="sm"
              onPublish={publish}
            />
            <Button
              size="sm"
              variant="outline"
              colorPalette="gray"
              fontFamily="heading"
              onClick={() => closeThen(() => onArchive(app))}
            >
              {TEACHER_ARCHIVE_COPY.archiveAction}
            </Button>
          </HStack>

          {detail === undefined ? (
            <HStack py={8} justify="center">
              <Spinner size="md" color="violet.500" />
            </HStack>
          ) : detail === null ? (
            <EmptyState
              title="This app’s details aren’t available"
              hint="It may have been removed, or the scholar is no longer in your school."
            />
          ) : (
            <>
              <TimeSection
                time={detail.time}
                hourNow={hourNow}
                builderName={app.builder.name}
              />
              {detail.learningContract && (
                <ContractSection contract={detail.learningContract} />
              )}
            </>
          )}
        </Stack>
      </Drawer.Body>
    </>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <Heading size="sm" color="navy.500" fontFamily="heading" fontWeight="700">
      {children}
    </Heading>
  );
}

function TimeSection({
  time,
  hourNow,
  builderName,
}: {
  time: ScholarAppDetail["time"];
  hourNow: number;
  builderName: string;
}) {
  const untracked =
    time.untrackedOnScreenMs >= 60_000
      ? formatAppTime(time.untrackedOnScreenMs)
      : null;
  // Whole minutes, Total = the rounded parts' sum, so the column adds up.
  const week = splitMinutes(time.last7Days);
  // The chart only when the two weeks it covers hold a minute of time.
  const hasRecentDays = time.days.some(
    (day) => splitMinutes(day).total >= 1,
  );
  const all = splitMinutes(time.total);
  const nothingYet = all.total === 0 && untracked === null;
  const rows: { label: string; week: number; total: number }[] = [
    { label: "Building", week: week.building, total: all.building },
    { label: "Playing", week: week.playing, total: all.playing },
    { label: "Total", week: week.total, total: all.total },
  ];

  return (
    <Stack gap={3}>
      <SectionHeading>Time</SectionHeading>
      {nothingYet ? (
        <EmptyState
          outline
          title="No time recorded with this app yet"
        />
      ) : (
        <>
          <Box
            borderWidth="1px"
            borderColor="gray.100"
            borderRadius="md"
            overflow="hidden"
          >
            <Table.Root size="sm" variant="line">
              <Table.Header>
                <Table.Row bg="gray.50">
                  <Table.ColumnHeader />
                  <Table.ColumnHeader
                    textAlign="end"
                    fontFamily="heading"
                    color="charcoal.400"
                  >
                    Last 7 days
                  </Table.ColumnHeader>
                  <Table.ColumnHeader
                    textAlign="end"
                    fontFamily="heading"
                    color="charcoal.400"
                  >
                    {sinceColumnLabel(time.countedSince, hourNow)}
                  </Table.ColumnHeader>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row) => {
                  const strong = row.label === "Total";
                  return (
                    <Table.Row
                      key={row.label}
                      fontWeight={strong ? "700" : "400"}
                      color="charcoal.500"
                    >
                      <Table.Cell fontFamily="heading">{row.label}</Table.Cell>
                      <Table.Cell textAlign="end" fontVariantNumeric="tabular-nums">
                        {formatAppMinutes(row.week)}
                      </Table.Cell>
                      <Table.Cell textAlign="end" fontVariantNumeric="tabular-nums">
                        {formatAppMinutes(row.total)}
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Root>
          </Box>
          {hasRecentDays && <AppDaysChart days={time.days} />}
          <Text fontSize="xs" color="charcoal.400" fontFamily="body">
            Building is the time around each request {builderName} sent the App
            designer in Edit. The rest of the time the app was open counts as
            playing.
          </Text>
          {untracked && (
            <Text fontSize="xs" color="charcoal.400" fontFamily="body">
              Older app builds only recorded that the app was open, so another{" "}
              {untracked} of open time isn’t counted here.
            </Text>
          )}
        </>
      )}
    </Stack>
  );
}

const BUILDING_COLOR = WEB_CHART_THEME.kinds.building;
const PLAYING_COLOR = WEB_CHART_THEME.kinds.playing;

/** The last 14 days, a stacked bar a day: building under playing, in School ›
 *  Screen time's colours (the same shared drawing as its activity bars). */
function AppDaysChart({ days }: { days: ScholarAppDetail["time"]["days"] }) {
  const [ref, width] = useWidth();
  const theme = usePageTheme();
  const values = useMemo(() => daysChartMinutes(days), [days]);
  const drawing = useMemo(() => {
    if (width < 100 || days.length === 0) return null;
    return renderStackedDaysSvg({
      width,
      height: 168,
      theme,
      days: days.map((day) => day.dayKey),
      values,
      ariaLabel: "Minutes building and playing this app, day by day for the last 14 days",
    });
  }, [width, days, values, theme]);

  return (
    <Stack gap={2}>
      <HStack justify="space-between" gap={3} flexWrap="wrap">
        <Text fontSize="sm" color="charcoal.500" fontFamily="heading" fontWeight="600">
          Last 14 days
        </Text>
        <Legend
          items={[
            { label: "Building", swatch: <Swatch color={BUILDING_COLOR} /> },
            { label: "Playing", swatch: <Swatch color={PLAYING_COLOR} /> },
          ]}
        />
      </HStack>
      <Box ref={ref} w="100%">
        {drawing ? (
          <SvgWithHover
            svg={drawing.svg}
            hits={drawing.hits}
            tooltip={(hit) => {
              const day = days[hit.dayIndex];
              const minutes = values[hit.dayIndex];
              if (!day || !minutes) return null;
              return (
                <>
                  <Text fontWeight="600" color="navy.500">
                    {dayKeyLabel(day.dayKey)}
                  </Text>
                  <HStack gap={1.5}>
                    <Swatch color={BUILDING_COLOR} />
                    <Text>Building {formatAppMinutes(minutes.building)}</Text>
                  </HStack>
                  <HStack gap={1.5}>
                    <Swatch color={PLAYING_COLOR} />
                    <Text>Playing {formatAppMinutes(minutes.playing)}</Text>
                  </HStack>
                </>
              );
            }}
          />
        ) : null}
      </Box>
    </Stack>
  );
}

function ContractSection({
  contract,
}: {
  contract: NonNullable<ScholarAppDetail["learningContract"]>;
}) {
  return (
    <Stack gap={3}>
      <SectionHeading>Learning contract</SectionHeading>
      <Text fontSize="sm" color="charcoal.500" fontFamily="body">
        From the activity “{contract.activityTitle}”
        {contract.unitId && (
          <>
            {" · "}
            <Link
              asChild
              color="violet.600"
              fontFamily="heading"
              fontWeight="600"
            >
              <NextLink
                href={curriculumUnitHref(contract.unitId, {
                  activityId: contract.activityId,
                })}
              >
                Edit in curriculum
              </NextLink>
            </Link>
          </>
        )}
      </Text>
      {/* The activity editor's own labels (components/nodeEditor/MissionFields.tsx). */}
      {contract.mission && (
        <Field label="Mission">
          <Text fontSize="sm" color="charcoal.500" fontFamily="body">
            {contract.mission}
          </Text>
        </Field>
      )}
      {contract.mustBeTrue.length > 0 && (
        <Field label="Must be true">
          <ContractList items={contract.mustBeTrue} />
        </Field>
      )}
      {contract.scholarOwns.length > 0 && (
        <Field label="Scholar owns">
          <ContractList items={contract.scholarOwns} />
        </Field>
      )}
    </Stack>
  );
}

function ContractList({ items }: { items: string[] }) {
  return (
    <chakra.ul
      listStyleType="disc"
      ps={5}
      fontSize="sm"
      color="charcoal.500"
      fontFamily="body"
    >
      {items.map((item, i) => (
        <chakra.li key={i} mt={i === 0 ? 0 : 1}>
          {item}
        </chakra.li>
      ))}
    </chakra.ul>
  );
}
