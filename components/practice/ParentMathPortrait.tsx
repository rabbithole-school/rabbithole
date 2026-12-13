"use client";

import { useState, type ReactNode } from "react";
import { Box, Flex, Grid, HStack, Portal, Text, Tooltip, VStack, chakra } from "@chakra-ui/react";
import { CaretRight } from "@phosphor-icons/react";
import type { DomainPortrait, MathPortrait } from "@/convex/mathPortrait";
import type {
  AreaSkillsBeyondStandards,
  GradeStandards,
  StandardShown,
} from "@/convex/lib/practice/standardsShown";
import { practiceDomainLabel } from "@/shared/practiceDomainLabels";
import { MasteryDot } from "@/components/MasteryDot";
import { StemText } from "@/components/practice/StemText";
import { superscriptExponents } from "@/shared/mathNotation";
import { MasteryGlyphSvg } from "@/components/MasteryGlyphSvg";
import { masteryDotColor } from "@/shared/masteryDialPalette";
import { TintedLevelCells } from "@/components/practice/TintedLevelCells";
import {
  AskAboutMathButton,
  PortraitPending,
  portraitFirstName,
} from "@/components/practice/MathSkillsPortrait";
import { isThinArea, parentLevelText, yearsFromGrade } from "@/shared/parentMathThin";
import {
  areaSkillCountLine,
  commonCoreStatusText,
  gradeOrdinal,
  MONTH_NAMES,
  mathContextLine,
  parentMathSummary,
} from "@/components/practice/parentMathDisplay";

/**
 * The parent Math page (`/parent/math`): a context line, one table drawn like
 * the teacher's Math Skills matrix for one scholar (the level across all math,
 * then a row per area, each against the grade equivalent and expanding to the
 * three skills most recently demonstrated there), and a line on the enrolled
 * grade's Common Core standards that opens the standards grid. Fed by `parents.childMathPortrait`; every
 * number is the server's, the same fields the teacher's `MathSkillsPortrait`
 * reads. Skills credited only by the placement check-in are counted, never
 * named.
 */

export interface ParentMathPortraitProps {
  /** undefined while the query is in flight. */
  portrait: MathPortrait | undefined;
  scholarName: string;
  /** Seeds the portal chat with "What is <name> working on in math?". */
  onAskAi?: (question: string) => void;
  /** Shown under the Common Core footnote: the portal's standing
   *  "part of the picture" note. */
  note?: ReactNode;
}

// A real <button> (not Box as="button") so `type="button"` is natively typed.
const RowButton = chakra("button");

/** "Grade 3" or "Kindergarten", for a standards row. */
export function standardsGradeLabel(grade: string): string {
  return grade === "K" ? "Kindergarten" : `Grade ${grade}`;
}

function standardStatusText(st: StandardShown): string {
  if (st.shownBy === "daily_work") return "Shown in daily work";
  if (st.shownBy === "check_in") return "Credited by the placement check-in";
  return "No data or not shown yet";
}

/**
 * A standard's mark. Daily work and not-shown-yet are the teacher studio's own
 * `MasteryDot`s (solid green check, grey dot). Placement credit keeps the
 * studio's hollow green ring but adds the green check inside, because for a
 * family a standard the check-in credited is met too; the ring alone read as
 * "not done".
 */
function StandardIcon({ st, size }: { st: Pick<StandardShown, "shownBy">; size: number }) {
  if (st.shownBy !== "check_in") {
    return <MasteryDot state={st.shownBy === "daily_work" ? "fluent" : "locked"} size={size} />;
  }
  const r = size / 2;
  const color = masteryDotColor("placed", "paper");
  const ring = Math.max(1.5, r * 0.28);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden style={{ display: "block", flexShrink: 0 }}>
      <circle cx={r} cy={r} r={r - ring / 2} fill="none" stroke={color} strokeWidth={ring} />
      <MasteryGlyphSvg cx={r} cy={r} r={r * 0.9} state="fluent" color={color} />
    </svg>
  );
}

/** One standard as a dot; its code, name and status in a hover card. */
function StandardDot({ st }: { st: StandardShown }) {
  return (
    <Tooltip.Root openDelay={100} closeDelay={0}>
      <Tooltip.Trigger asChild>
        <Box
          as="span"
          tabIndex={0}
          display="inline-flex"
          borderRadius="full"
          cursor="default"
          aria-label={`${st.code}${st.name ? `, ${st.name}` : ""}: ${standardStatusText(st)}`}
          _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "2px" }}
        >
          <StandardIcon st={st} size={14} />
        </Box>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content px={2.5} py={2} maxW="300px">
            <Text fontSize="xs" fontWeight="700" fontVariantNumeric="tabular-nums">
              {st.code}
            </Text>
            {st.name && (
              <Text fontSize="xs" mt={0.5}>
                {st.name}
              </Text>
            )}
            {st.example && (
              <Box mt={1.5} fontSize="xs">
                <Text as="span" color="whiteAlpha.800">
                  For example:{" "}
                </Text>
                <StemText value={superscriptExponents(st.example)} fontSize={12} align="left" weight={400} color="white" />
              </Box>
            )}
            <Text fontSize="2xs" color="whiteAlpha.800" mt={1}>
              {standardStatusText(st)}
            </Text>
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

/**
 * One skill the child has shown: its mark (daily work or check-in), its name,
 * and a sample problem when there is one. The "Recently demonstrated" list and
 * the "Beyond Common Core" list both use it.
 */
function SkillRow({ label, shownBy, example }: { label: string; shownBy: StandardShown["shownBy"]; example?: string }) {
  return (
    <Flex as="li" align="flex-start" gap={2}>
      {/* Nudged down to sit on the first line of the label. */}
      <Box pt="3px">
        <StandardIcon st={{ shownBy }} size={14} />
      </Box>
      <Box minW={0}>
        <Text fontFamily="body" fontSize="sm" lineHeight="20px" color="charcoal.700">
          {label}
        </Text>
        {example && (
          <Flex align="baseline" gap={1.5} mt={0.5} color="fg.muted" fontSize="xs">
            <Text as="span" fontFamily="body" flexShrink={0}>
              For example:
            </Text>
            <StemText
              value={superscriptExponents(example)}
              fontSize={13}
              align="left"
              weight={400}
              color="var(--chakra-colors-charcoal-600)"
            />
          </Flex>
        )}
      </Box>
    </Flex>
  );
}

/** One area's skills beyond Common Core, each with an example problem when there is one. */
function BeyondArea({ area }: { area: AreaSkillsBeyondStandards }) {
  return (
    <Box>
      <Text fontFamily="body" fontSize="xs" color="charcoal.500" mb={1}>
        {practiceDomainLabel(area.domain)}
      </Text>
      <VStack as="ul" align="stretch" gap={2} listStyleType="none" m={0} p={0}>
        {area.skills.map((sk) => (
          <SkillRow key={sk.nodeKey} label={sk.label} shownBy={sk.shownBy} example={sk.example} />
        ))}
      </VStack>
    </Box>
  );
}

/**
 * Skills the child has shown that no Common Core standard covers, under the
 * standards grid: Rabbithole's math is a superset of the standards.
 */
function BeyondStandards({ areas, firstName }: { areas: AreaSkillsBeyondStandards[]; firstName: string }) {
  return (
    <Box mt={4} pt={3} borderTopWidth="1px" borderColor="border.muted">
      <Text fontFamily="heading" fontSize="sm" fontWeight="600" color="charcoal.700">
        Beyond Common Core
      </Text>
      <Text fontFamily="body" fontSize="xs" color="fg.muted" mt={0.5} mb={2.5}>
        Our curriculum is a superset of Common Core. Here are other skills {firstName} has shown in Rabbithole:
      </Text>
      <VStack align="stretch" gap={3}>
        {areas.map((a) => (
          <BeyondArea key={a.domain} area={a} />
        ))}
      </VStack>
    </Box>
  );
}

/**
 * All of math's Common Core standards, one row of dots per grade from the
 * grade in progress down to kindergarten, each standard named in a hover card.
 */
function StandardsGrid({ groups }: { groups: GradeStandards[] }) {
  const present = new Set(groups.flatMap((g) => g.standards.map((st) => st.shownBy)));
  return (
    <Box>
      <VStack align="stretch" gap={2}>
        {groups.map((g) => (
          <Flex key={g.grade} align="center" gap={3}>
            <Text fontFamily="body" fontSize="xs" color="charcoal.500" w="92px" flexShrink={0}>
              {standardsGradeLabel(g.grade)}
            </Text>
            <Flex flex="1" wrap="wrap" gap={1.5} minW={0}>
              {g.standards.map((st) => (
                <StandardDot key={st.code} st={st} />
              ))}
            </Flex>
            <Text
              fontFamily="body"
              fontSize="xs"
              color="charcoal.500"
              w="64px"
              textAlign="right"
              flexShrink={0}
              fontVariantNumeric="tabular-nums"
            >
              {g.shown} of {g.total}
            </Text>
          </Flex>
        ))}
      </VStack>
      <HStack gap={4} mt={2} wrap="wrap">
        {(["daily_work", "check_in", null] as const)
          .filter((by) => present.has(by))
          .map((by) => (
            <HStack key={by ?? "none"} gap={1.5}>
              <StandardIcon st={{ shownBy: by }} size={10} />
              <Text fontFamily="body" fontSize="2xs" color="charcoal.400">
                {by === "daily_work" ? "Daily work" : by === "check_in" ? "Placement check-in" : "No data or not shown yet"}
              </Text>
            </HStack>
          ))}
      </HStack>
    </Box>
  );
}

// Area | Grade level | Years above grade | chevron — the teacher matrix's two
// readings of a cell (the level, and the signed Δ against the grade
// equivalent) as two columns, on the matrix's green/gray washes.
const MATRIX_COLUMNS = { base: "0.875rem minmax(0, 1fr) 4.25rem 6.5rem", md: "1rem minmax(0, 1fr) 4.5rem 10.5rem" };
/** The two tinted number cells for one level, or "Just getting started". */
function LevelCells({ level, gradeEquivalent, thin }: { level: number | null; gradeEquivalent: number | null; thin?: boolean }) {
  if (thin || level === null) {
    return (
      <Text gridColumn="span 2" fontFamily="body" fontSize="xs" color="fg.muted" textAlign="right" pr={2}>
        Just getting started
      </Text>
    );
  }
  return (
    <TintedLevelCells
      level={level}
      gradeEquivalent={gradeEquivalent}
      levelText={parentLevelText(level, "table")}
      distance={gradeEquivalent !== null ? yearsFromGrade(level, gradeEquivalent) : null}
    />
  );
}

function MatrixAreaRow({ area, gradeEquivalent, first }: { area: DomainPortrait; gradeEquivalent: number | null; first: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = `math-area-${area.domain}`;
  const skills = area.recentFluentSkills ?? [];
  const countLine = areaSkillCountLine(area.fluentSkills, area.placementSkills);
  return (
    <Box borderTopWidth={first ? 0 : "1px"} borderColor="border.muted">
      <RowButton
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        w="full"
        textAlign="left"
        px={{ base: 3, md: 4 }}
        py={1.5}
        cursor="pointer"
        _hover={{ bg: "bg.subtle" }}
        _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
      >
        <Grid templateColumns={MATRIX_COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
          <Box color="fg.muted" display="flex" transform={open ? "rotate(90deg)" : undefined} transition="transform 0.15s">
            <CaretRight size={14} weight="bold" aria-hidden />
          </Box>
          <Text fontFamily="body" fontSize="sm" fontWeight="400" color="charcoal.600" minW={0} overflowWrap="normal" wordBreak="normal">
            {area.label}
          </Text>
          <LevelCells level={area.gradeValue} gradeEquivalent={gradeEquivalent} thin={isThinArea(area)} />
        </Grid>
      </RowButton>
      {open && (
        <Box id={panelId} pl={{ base: "calc(0.75rem + 0.875rem + 0.375rem)", md: "calc(1rem + 1rem + 0.5rem)" }} pr={{ base: 3, md: 4 }} pb={3}>
          {skills.length > 0 && (
            <>
              <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
                Recently demonstrated
              </Text>
              <VStack as="ul" align="stretch" gap={2} listStyleType="none" m={0} p={0} mb={2}>
                {skills.map((sk) => (
                  <SkillRow key={sk.nodeKey} label={sk.label} shownBy="daily_work" example={sk.example} />
                ))}
              </VStack>
            </>
          )}
          {countLine && (
            <Text fontFamily="body" fontSize="xs" color="fg.muted">
              {countLine}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}

/**
 * The Math page's table, drawn like the teacher's Math Skills matrix for
 * one scholar: a title naming the grade equivalent (enrolled grade plus school
 * month), then the level across all math, then one row per area. Each level sits on
 * the matrix's wash for its distance from the grade equivalent, with that
 * distance in years beside it.
 */
function MatrixTable({
  areas,
  firstName,
  overallLevel,
  gradeEquivalent,
  enrolledGradeRank,
  asOfMs,
}: {
  areas: DomainPortrait[];
  firstName: string;
  overallLevel: number | null;
  gradeEquivalent: number | null;
  enrolledGradeRank: number | null;
  asOfMs: number;
}) {
  return (
    <Box borderWidth="1px" borderColor="border.default" borderRadius="lg" bg="bg.default" overflow="hidden">
      <Text fontFamily="body" fontSize="sm" color="fg.muted" px={{ base: 3, md: 4 }} pt={3} pb={2.5}>
        {gradeEquivalent !== null && enrolledGradeRank !== null
          ? `${firstName}'s math skills vs. Common Core expectations for ${MONTH_NAMES[new Date(asOfMs).getMonth()]} of ${gradeOrdinal(enrolledGradeRank)}`
          : `${firstName}'s math skills by area`}
      </Text>
      {/* The roll-up rests on two or more solid areas; with one it is left out. */}
      {overallLevel !== null && (
        <Grid templateColumns={MATRIX_COLUMNS} columnGap={{ base: 1.5, md: 2 }} px={{ base: 3, md: 4 }} py={1.5} alignItems="center" minH="52px" borderTopWidth="1px" borderBottomWidth="3px" borderTopColor="border.muted" borderBottomColor="charcoal.300">
          <Text gridColumn="span 2" fontFamily="heading" fontSize="md" fontWeight="800" color="charcoal.900">
            Across all math
          </Text>
          <LevelCells level={overallLevel} gradeEquivalent={gradeEquivalent} />
        </Grid>
      )}
      {areas.map((d, i) => (
        <MatrixAreaRow key={d.domain} area={d} gradeEquivalent={gradeEquivalent} first={i === 0} />
      ))}
    </Box>
  );
}

/**
 * One line on the enrolled grade's Common Core standards: already complete,
 * on schedule, or not yet (`commonCoreStatusText`). Opens the standards grid.
 */
function CommonCoreStatus({
  group,
  asOfMs,
  open,
  onToggle,
}: {
  group: GradeStandards;
  asOfMs: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { status, sentence, onTrack } = commonCoreStatusText(group, asOfMs);
  return (
    <RowButton
      type="button"
      aria-expanded={open}
      aria-controls="math-view-standards"
      onClick={onToggle}
      display="flex"
      alignItems="center"
      gap={2}
      w="full"
      textAlign="left"
      px={4}
      py={3}
      borderWidth="1px"
      borderColor="border.default"
      borderRadius="lg"
      bg="bg.default"
      cursor="pointer"
      _hover={{ bg: "bg.subtle" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "2px" }}
    >
      <Box color="fg.muted" display="flex" transform={open ? "rotate(90deg)" : undefined} transition="transform 0.15s">
        <CaretRight size={14} weight="bold" aria-hidden />
      </Box>
      <Text flex="1" fontFamily="body" fontSize="sm" color="charcoal.700" minW={0}>
        <Text as="span" fontWeight="700" color={onTrack ? "green.700" : "charcoal.700"}>
          {status}
        </Text>{" "}
        {sentence}
      </Text>
    </RowButton>
  );
}

export function ParentMathPortrait({ portrait, scholarName, onAskAi, note }: ParentMathPortraitProps) {
  const [view, setView] = useState<"level" | "standards">("level");
  const firstName = portraitFirstName(scholarName);
  // An area with no credited skill at all is not listed.
  const summary = portrait === undefined ? null : parentMathSummary(portrait);
  const areas = summary?.areas ?? [];
  if (portrait === undefined || summary === null || areas.length === 0) {
    return <PortraitPending portrait={portrait && { ...portrait, domains: areas }} firstName={firstName} />;
  }

  const overall = portrait.overall;
  const { enrolledStandards, gradeEquivalent } = summary;
  // Nothing on a child with no solid area. One solid area is enough for the
  // table, without the roll-up row or the Common Core line, which rest on more
  // than one area.
  if (!summary.solid) {
    return (
      <VStack align="stretch" gap={4} maxW="720px">
        <VStack gap={2} py={12} textAlign="center" color="charcoal.400" maxW="md" mx="auto">
          <Text fontFamily="heading" fontSize="sm" color="charcoal.500">
            Not enough math yet
          </Text>
          <Text fontFamily="body" fontSize="sm">
            Grade levels will show here once {firstName} has practiced across more areas of math.
          </Text>
        </VStack>
        {note}
        {onAskAi && <AskAboutMathButton firstName={firstName} onAskAi={onAskAi} />}
      </VStack>
    );
  }

  return (
    <VStack align="stretch" gap={4} maxW="720px">
      <Text fontFamily="body" fontSize="sm" color="fg.muted">
        {mathContextLine(firstName, overall?.termSinceDay)}
      </Text>

      <MatrixTable
        areas={areas}
        firstName={firstName}
        overallLevel={summary.overallLevel}
        gradeEquivalent={gradeEquivalent}
        enrolledGradeRank={overall?.enrolledGradeRank ?? null}
        asOfMs={portrait.asOfMs}
      />
      {/* With one solid area only an on-schedule line shows (`parentMathSummary`). */}
      {enrolledStandards && summary.commonCoreShown && (
        <CommonCoreStatus
          group={enrolledStandards}
          asOfMs={portrait.asOfMs}
          open={view === "standards"}
          onToggle={() => setView((v) => (v === "standards" ? "level" : "standards"))}
        />
      )}
      {/* Only the enrolled grade's standards: a gap in an earlier or later
          grade is not something to put in front of a parent. */}
      {view === "standards" && enrolledStandards && (
        <Box
          id="math-view-standards"
          borderWidth="1px"
          borderColor="border.default"
          borderRadius="lg"
          bg="bg.default"
          px={4}
          py={3}
        >
          <StandardsGrid groups={[enrolledStandards]} />
          {(overall?.beyondStandards ?? []).length > 0 && (
            <BeyondStandards areas={overall!.beyondStandards!} firstName={firstName} />
          )}
        </Box>
      )}

      <Text fontFamily="body" fontSize="xs" color="fg.subtle">
        Grade levels and standards follow the Common Core math standards. Standards counts cover the ones Rabbithole practises.
      </Text>

      {note}

      {onAskAi && <AskAboutMathButton firstName={firstName} onAskAi={onAskAi} />}
    </VStack>
  );
}
