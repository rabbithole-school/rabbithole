"use client";

/**
 * The parent portal's Home tab: what a family needs this week, in one
 * screen. Andy's call on the parent portal decision board (2026-11-18): the
 * portal opens here instead of on Records.
 *
 * Every block reuses a read another tab already makes and links out to that
 * tab, so nothing is drawn a second way (T1): forms (Records), unread
 * messages (Messages), this week's homework drawn by the Homework tab's own
 * week block, the next day off (Calendar), and the BunnyPad's freeze
 * (BunnyPad). A staff preview shows only the blocks it may read.
 *
 * A summary strip leads with two cards: Math (`mathHomeCard`, the Math page's
 * own rules over `parents.childMathPortrait`) and Reading & writing
 * (`readingHomeCard`, the page's roll-up count over
 * `parents.childReadingWriting`). Green on them means only "at or above
 * grade level", carried by one dot per card. Both reads are open to a staff
 * preview.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { Box, Flex, Heading, HStack, SimpleGrid, Spinner, Text, VStack } from "@chakra-ui/react";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Surface } from "@/components/ui/Surface";
import { useNow } from "@/hooks/useNow";
import { formatBedtimeClock } from "@/shared/bedtime";
import { ParentHomeworkThisWeek } from "./ParentHomeworkTab";
import { rangeLabel } from "./ParentCalendarTab";
import { readingHomeCard } from "./parentReadingWritingDisplay";
import { mathHomeCard, type HomeCardText } from "@/components/practice/parentMathDisplay";
import { gradeEquivalentFromRank } from "@/shared/gradeEquivalent";

function LinkRow({
  label,
  detail,
  href,
  action,
}: {
  label: string;
  detail?: string | null;
  href: string;
  action: string;
}) {
  return (
    <HStack justify="space-between" align="center" gap={3} px={4} py={3}>
      <Box minW={0}>
        <Text fontFamily="heading" fontWeight="600" fontSize="sm" color="charcoal.700">
          {label}
        </Text>
        {detail && (
          <Text fontFamily="body" fontSize="sm" color="charcoal.500" lineClamp={2}>
            {detail}
          </Text>
        )}
      </Box>
      <Link href={href} style={{ flexShrink: 0 }}>
        <Text as="span" fontFamily="heading" fontSize="sm" fontWeight="600" color="violet.600">
          {action} ›
        </Text>
      </Link>
    </HStack>
  );
}

function SectionHeading({
  children,
  href,
  action,
}: {
  children: ReactNode;
  href: string;
  action: string;
}) {
  return (
    <HStack justify="space-between" px={4} pt={3} pb={1}>
      <Heading as="h2" fontSize="sm" fontFamily="heading" color="navy.500">
        {children}
      </Heading>
      <Link href={href}>
        <Text as="span" fontFamily="heading" fontSize="sm" fontWeight="600" color="violet.600">
          {action} ›
        </Text>
      </Link>
    </HStack>
  );
}

/**
 * A summary card: the area's name and a link to its tab, a large plain
 * headline, a line beside a dot (green only at or above grade level, gray
 * otherwise), and a gray line at the bottom. The dot is the card's only color.
 */
function SummaryCard({
  title,
  href,
  text,
}: {
  title: string;
  href: string;
  /** undefined while the read is in flight. */
  text: HomeCardText | undefined;
}) {
  return (
    <Surface p={0} overflow="hidden" display="flex" flexDirection="column">
      <SectionHeading href={href} action="Details">
        {title}
      </SectionHeading>
      {/* Held at the loaded card's height, so nothing below jumps. */}
      <VStack align="stretch" gap={1.5} px={4} pb={4} pt={1} minH="108px" flex="1">
        {text === undefined ? (
          <Flex justify="center" align="center" flex="1">
            <Spinner size="sm" color="violet.400" />
          </Flex>
        ) : (
          <>
            <Text fontFamily="heading" fontSize="2xl" fontWeight="700" color="charcoal.800" lineHeight="1.15">
              {text.headline}
              {text.headlineNote && (
                <Text as="span" fontSize="sm" fontWeight="500" color="fg.muted" ml={2}>
                  {text.headlineNote}
                </Text>
              )}
            </Text>
            {text.dot && (
              <HStack gap={2} align="center">
                <Box
                  w="8px"
                  h="8px"
                  borderRadius="full"
                  flexShrink={0}
                  bg={text.dot.atOrAboveGrade ? "green.600" : "gray.400"}
                  aria-hidden
                />
                <Text fontFamily="body" fontSize="sm" color="charcoal.700">
                  {text.dot.text}
                </Text>
              </HStack>
            )}
            {text.sub && (
              <Text fontFamily="body" fontSize="sm" color="fg.muted" mt="auto">
                {text.sub}
              </Text>
            )}
          </>
        )}
      </VStack>
    </Surface>
  );
}

function MathSummaryCard({ scholarId, href }: { scholarId: Id<"users">; href: string }) {
  const portrait = useQuery(api.parents.childMathPortrait, { scholarId });
  return <SummaryCard title="Math" href={href} text={portrait ? mathHomeCard(portrait) : undefined} />;
}

function ReadingSummaryCard({
  scholarId,
  firstName,
  now,
  href,
}: {
  scholarId: Id<"users">;
  firstName: string;
  now: number;
  href: string;
}) {
  const data = useQuery(api.parents.childReadingWriting, { scholarId });
  const competencies = data?.competencies;
  const text = competencies
    ? readingHomeCard(
        firstName,
        now,
        competencies.enrolledGradeRank,
        gradeEquivalentFromRank(competencies.enrolledGradeRank, new Date(now)),
        competencies.areas,
      )
    : undefined;
  return <SummaryCard title="Reading & writing" href={href} text={text} />;
}

export function ParentHomeTab({
  scholarId,
  childName,
  hrefQuery,
  preview,
  formsBanner,
  pictureNote,
}: {
  scholarId: Id<"users">;
  childName: string;
  /** `?child=…` (or `?remote=…` in a staff preview), carried on every link. */
  hrefQuery: string;
  preview: boolean;
  /** The Records forms banner, which shows itself only when forms need the
   *  family. Passed in so school-only form code stays with the dashboard. */
  formsBanner?: ReactNode;
  /** The portal's standing "part of the picture" note, under the heading. */
  pictureNote?: ReactNode;
}) {
  const now = useNow(30_000);
  const tabHref = (tab: string) => `/parent/${tab}${hrefQuery}`;
  const calendar = useQuery(api.academicCalendar.upcomingForScholar, { scholarId });
  // Guardian-only reads; a staff preview skips them.
  const threads = useQuery(
    api.parentMessages.listMyGuardianThreads,
    preview ? "skip" : {},
  );
  const bunnyPad = useQuery(
    api.scheduledFreezes.forParentCard,
    preview ? "skip" : { scholarId },
  );

  const firstName = childName.split(" ")[0] || "Your child";
  const unread = (threads ?? []).filter(
    (thread) =>
      thread.hasUnread &&
      (thread.scholarName === null || thread.scholarName === childName),
  );
  const nextDayOff = calendar?.upcoming[0] ?? null;

  let bunnyPadLine: { label: string; detail: string | null } | null = null;
  if (bunnyPad) {
    const frozen = bunnyPad.devices.filter(
      (d) => d.frozenUntil !== null && d.frozenUntil > now,
    );
    const until = (rows: typeof frozen) =>
      formatBedtimeClock(Math.max(...rows.map((d) => d.frozenUntil!)), bunnyPad.timeZone);
    const school = frozen.filter((d) => d.frozenBy === "school");
    const nextPlan = bunnyPad.plans[0]?.text ?? null;
    bunnyPadLine =
      school.length > 0
        ? { label: `Frozen by the school until ${until(school)}`, detail: null }
        : frozen.length > 0
          ? { label: `Frozen until ${until(frozen)}`, detail: nextPlan && `Planned: ${nextPlan}` }
          : { label: "Not frozen", detail: nextPlan ? `Planned: ${nextPlan}` : null };
  }

  return (
    <VStack align="stretch" gap={4}>
      <Heading as="h1" size="lg" fontFamily="heading" color="navy.500">
        {firstName}&apos;s week
      </Heading>

      <SimpleGrid columns={{ base: 1, md: 2 }} gap={4}>
        <MathSummaryCard scholarId={scholarId} href={tabHref("math")} />
        <ReadingSummaryCard
          scholarId={scholarId}
          firstName={firstName}
          now={now}
          href={tabHref("reading")}
        />
      </SimpleGrid>

      {formsBanner}

      {pictureNote}

      {unread.length > 0 && (
        <Surface p={0} overflow="hidden">
          {unread.slice(0, 3).map((thread, index) => (
            <Box key={thread._id} borderTopWidth={index === 0 ? 0 : "1px"} borderColor="gray.100">
              <LinkRow
                label={`New message from ${thread.lastMessageAuthorName ?? thread.teacherName ?? "the school"}`}
                detail={thread.lastPreview || null}
                href={tabHref("messages")}
                action="Read"
              />
            </Box>
          ))}
        </Surface>
      )}

      <Surface p={0} overflow="hidden">
        <SectionHeading href={tabHref("homework")} action="Whole month">
          Homework
        </SectionHeading>
        <ParentHomeworkThisWeek scholarId={scholarId} />
      </Surface>

      {(calendar || bunnyPadLine) && (
        <Surface p={0} overflow="hidden">
          {calendar && (
            <LinkRow
              label={nextDayOff ? `No school: ${nextDayOff.label}` : "No days off coming up"}
              detail={nextDayOff ? rangeLabel(nextDayOff.startDayKey, nextDayOff.endDayKey) : null}
              href={tabHref("calendar")}
              action="Calendar"
            />
          )}
          {bunnyPadLine && (
            <Box borderTopWidth={calendar ? "1px" : 0} borderColor="gray.100">
              <LinkRow
                label={`BunnyPad: ${bunnyPadLine.label}`}
                detail={bunnyPadLine.detail}
                href={tabHref("bunnypad")}
                action="BunnyPad"
              />
            </Box>
          )}
        </Surface>
      )}
    </VStack>
  );
}
