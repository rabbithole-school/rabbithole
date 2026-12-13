"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Box, Flex, Grid, HStack, Spinner, Text, VStack, chakra } from "@chakra-ui/react";
import { ArrowRight, CaretRight } from "@phosphor-icons/react";
import type { ParentCompetencies, ParentGradedCompetency } from "@/convex/competencyScores";
import { MasteryDot } from "@/components/MasteryDot";
import { useNow } from "@/hooks/useNow";
import { TintedLevelCells } from "@/components/practice/TintedLevelCells";
import {
  competencyTitle,
  halfGradeText,
  halfYearsFromGrade,
  pieceLines,
  ratedByTeacherLine,
} from "@/components/competency/competencyDisplay";
import { gradeEquivalentFromRank } from "@/shared/gradeEquivalent";
import { competencyRatingLabel } from "@/shared/competencyFrameworks";
import { portraitFirstName } from "@/components/practice/MathSkillsPortrait";
import { formatDayKeyShort } from "@/components/practice/parentMathDisplay";
import {
  competencyRowOpens,
  dictationLine,
  hasSpokenFeatured,
  levelsSnapshotLine,
  levelsStartAt,
  piecesOfWorkLine,
  phonicsDaysLine,
  phonicsLevelsLine,
  readingContextLine,
  readingRollupLine,
  remainingWordCount,
  sinceDayText,
  type ReadingRollupLine,
} from "@/components/parent/parentReadingWritingDisplay";

/**
 * The parent Reading & writing page (`/parent/reading`): a context line, the words the child used in Rabbithole
 * for the first time, and, for a child who practices regularly, their phonics
 * practice on the BunnyPad. Fed by `parents.childReadingWriting`; the layout and card
 * style follow the Math page (`ParentMathPortrait.tsx`). No scores or counts of
 * words written: the child's own words carry the page. A small table of
 * reading and writing levels sits on top (`competencies`) once any area has
 * one. A row with a level opens, like the Math table's: to
 * what the child does well, what they are working on, and the pieces of work
 * the level rests on; Writing opens to its six traits and Critical thinking to
 * its three parts (each with the note that it moves with writing), each opening the same
 * way. No quotes of the child's writing, ranges or reasons reach it. Reading
 * fluency appears there once a teacher has rated one of its parts, with the
 * rated parts listed under it ("Accuracy: Proficient").
 */

/** What `parents.childReadingWriting` returns once loaded. */
export interface ParentReadingWritingData {
  /** YYYY-MM-DD in the school's zone, the same field the Math page uses. */
  windowStartsDay: string | null;
  newWords: {
    /** All new words since `sinceDay`. */
    count: number;
    sinceDay: string;
    /** Up to 3. `firstUsedDay` is YYYY-MM-DD in the school's zone. `spoken`
     *  marks a first use that was dictated, so software wrote it down. The
     *  child's sentence is never sent: the portal shows no raw chat. */
    featured: { word: string; firstUsedDay: string; spoken: boolean }[];
    /** Up to 6 further words. */
    more: string[];
  } | null;
  /** Present only for a child who practices phonics regularly on the
   *  BunnyPad (the server applies the threshold). `level` is a step in the
   *  phonics app's own sequence, never a reading or grade level. */
  phonicsPractice?: {
    level: number | null;
    levelTitle: string | null;
    levelsCompleted: number;
    practiceDays: number;
  } | null;
  /** Reading and writing areas and Writing's traits with their levels and
   *  detail, and a teacher-rated area's rated parts with their ratings
   *  (`parentCompetencyAreas`). */
  competencies: ParentCompetencies;
}

export interface ParentReadingWritingProps {
  /** undefined while the query is in flight. */
  data: ParentReadingWritingData | undefined;
  scholarName: string;
  /** The portal's Portfolio tab, carrying the page's `?child=` query. */
  portfolioHref?: string;
  /** The portal's Messages tab, for the roll-up line's "teachers" link. */
  messagesHref?: string;
  /** The portal's standing "part of the picture" note, always last. It is
   *  told whether the levels table is showing, since its words differ. */
  note: (levelsShowing: boolean) => ReactNode;
}

function Card({ title, aside, sub, children }: { title: string; aside?: ReactNode; sub?: string; children?: ReactNode }) {
  return (
    <Box borderWidth="1px" borderColor="border.default" borderRadius="lg" bg="bg.default" px={4} py={3}>
      <Flex align="baseline" justify="space-between" gap={3} wrap="wrap">
        <Text fontFamily="heading" fontSize="md" fontWeight="700" color="charcoal.700">
          {title}
        </Text>
        {aside}
      </Flex>
      {sub && (
        <Text fontFamily="body" fontSize="sm" color="fg.muted" mt={0.5}>
          {sub}
        </Text>
      )}
      {children}
    </Box>
  );
}

function NewWordsCard({
  newWords,
  firstName,
}: {
  newWords: NonNullable<ParentReadingWritingData["newWords"]>;
  firstName: string;
}) {
  const rest = remainingWordCount(newWords.count, newWords.featured.length, newWords.more.length);
  return (
    <Card
      title="New words"
      aside={
        <Text fontFamily="body" fontSize="sm" color="fg.muted">
          <Text as="span" color="charcoal.700" fontVariantNumeric="tabular-nums">
            {newWords.count}
          </Text>{" "}
          {sinceDayText(newWords.sinceDay)}
        </Text>
      }
    >
      {newWords.featured.length > 0 && (
        <VStack as="ul" align="stretch" gap={0} listStyleType="none" m={0} p={0} mt={2}>
          {newWords.featured.map((f, i) => {
            const word = (
              <Text fontFamily="body" fontSize="sm" fontWeight="500" color="charcoal.700" minW={0}>
                {f.word}
              </Text>
            );
            const day = (
              <Text as="span" fontSize="xs" color="fg.muted" whiteSpace="nowrap">
                {formatDayKeyShort(f.firstUsedDay)}
                {f.spoken && " · spoken"}
              </Text>
            );
            return (
              <Flex
                as="li"
                key={f.word}
                align="baseline"
                gap={3}
                py={2}
                borderTopWidth={i === 0 ? 0 : "1px"}
                borderColor="border.muted"
              >
                {word}
                {day}
              </Flex>
            );
          })}
        </VStack>
      )}
      {(newWords.more.length > 0 || rest > 0) && (
        <HStack wrap="wrap" gap={1.5} mt={2}>
          {newWords.more.map((w) => (
            <Box
              key={w}
              px={2}
              py={0.5}
              borderRadius="full"
              bg="gray.100"
              fontFamily="body"
              fontSize="xs"
              color="charcoal.700"
            >
              {w}
            </Box>
          ))}
          {rest > 0 && (
            <Text fontFamily="body" fontSize="xs" color="fg.muted">
              and {rest} more
            </Text>
          )}
        </HStack>
      )}
      <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={3}>
        Words {firstName} used in Rabbithole for the first time.
      </Text>
      {hasSpokenFeatured(newWords.featured) && (
        <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={1}>
          Spoken words are written down by software, which sometimes mishears a child.
        </Text>
      )}
    </Card>
  );
}

function PhonicsPracticeCard({
  phonics,
  windowStartsDay,
}: {
  phonics: NonNullable<ParentReadingWritingData["phonicsPractice"]>;
  windowStartsDay: string | null;
}) {
  return (
    <Card
      title="Phonics practice"
      aside={
        phonics.level !== null ? (
          <Text fontFamily="body" fontSize="sm" color="fg.muted">
            Level{" "}
            <Text as="span" color="charcoal.700" fontVariantNumeric="tabular-nums">
              {phonics.level}
            </Text>
          </Text>
        ) : undefined
      }
      sub={phonics.levelTitle ?? undefined}
    >
      <VStack as="ul" align="stretch" gap={0} listStyleType="none" m={0} p={0} mt={2}>
        {[phonicsLevelsLine(phonics.levelsCompleted, windowStartsDay), phonicsDaysLine(phonics.practiceDays)].map(
          (line, i) => (
            <Text
              as="li"
              key={line}
              fontFamily="body"
              fontSize="sm"
              color="charcoal.700"
              py={2}
              borderTopWidth={i === 0 ? 0 : "1px"}
              borderColor="border.muted"
            >
              {line}
            </Text>
          ),
        )}
      </VStack>
      <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={3}>
        From the phonics app on the BunnyPad.
      </Text>
    </Card>
  );
}

// chevron | Area | Grade level | Distance — the parent Math table's columns
// (`MATRIX_COLUMNS` in ParentMathPortrait.tsx), so the two tables line up.
const AREA_COLUMNS = { base: "0.875rem minmax(0, 1fr) 4.25rem 6.5rem", md: "1rem minmax(0, 1fr) 4.5rem 10.5rem" };
/** Detail sits past the chevron's gutter, as on the Math table. */
const DETAIL_PL = { base: "calc(0.75rem + 0.875rem + 0.375rem)", md: "calc(1rem + 1rem + 0.5rem)" };
const ROW_PX = { base: 3, md: 4 };

const RowButton = chakra("button");

type GradedArea = ParentGradedCompetency & { traits?: ParentGradedCompetency[] };

function Chevron({ open }: { open: boolean }) {
  return (
    <Box color="fg.muted" display="flex" transform={open ? "rotate(90deg)" : undefined} transition="transform 0.15s">
      <CaretRight size={14} weight="bold" aria-hidden />
    </Box>
  );
}

/** The level and distance cells for a graded row, or "Not enough yet" across both. */
function LevelCells({ row, gradeEquivalent }: { row: ParentGradedCompetency; gradeEquivalent: number | null }) {
  if (row.status !== "level" || row.level === undefined) {
    return (
      <Text gridColumn="span 2" fontFamily="body" fontSize="xs" color="fg.muted" textAlign="center">
        Not enough yet
      </Text>
    );
  }
  return (
    <TintedLevelCells
      level={row.level}
      gradeEquivalent={gradeEquivalent}
      levelText={halfGradeText(row.level)}
      distance={gradeEquivalent !== null ? halfYearsFromGrade(row.level, gradeEquivalent) : null}
    />
  );
}

/** One line of "Doing well" or "Working on": a marker on the first line, then the point. */
function PointRow({ marker, text }: { marker: ReactNode; text: string }) {
  return (
    <Flex as="li" align="flex-start" gap={2}>
      {/* Nudged down to sit on the first line of the text. */}
      <Box pt="3px" flexShrink={0}>
        {marker}
      </Box>
      <Text fontFamily="body" fontSize="sm" lineHeight="20px" color="charcoal.700" minW={0}>
        {text}
      </Text>
    </Flex>
  );
}

function PointSection({ title, marker, points }: { title: string; marker: ReactNode; points: readonly string[] }) {
  if (points.length === 0) return null;
  return (
    <Box>
      <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
        {title}
      </Text>
      <VStack as="ul" align="stretch" gap={2} listStyleType="none" m={0} p={0}>
        {points.map((point, i) => (
          <PointRow key={i} marker={marker} text={point} />
        ))}
      </VStack>
    </Box>
  );
}

/** The quiet caveat a level carries (critical thinking's tie to the writing level), when it has one. */
function LevelNote({ note }: { note: string | undefined }) {
  if (!note) return null;
  return (
    <Text fontFamily="body" fontSize="xs" color="fg.muted">
      {note}
    </Text>
  );
}

/**
 * What a graded row opens to: what the child does well (a green check, as the
 * Math page marks a skill shown), what they are working on next (a quiet
 * arrow: next steps, not faults), and the pieces of work behind the level as
 * plain text.
 */
function CompetencyDetail({ row, id, indent }: { row: ParentGradedCompetency; id: string; indent?: boolean }) {
  const lines = pieceLines(row.pieces);
  return (
    <VStack id={id} align="stretch" gap={3} pl={DETAIL_PL} ml={indent ? 4 : 0} pr={ROW_PX} pb={3}>
      <LevelNote note={row.note} />
      <PointSection title="Doing well" marker={<MasteryDot state="fluent" size={14} />} points={row.strengths} />
      <PointSection
        title="Working on"
        marker={
          <Box color="charcoal.400" display="flex">
            <ArrowRight size={14} weight="bold" aria-hidden />
          </Box>
        }
        points={row.workingOn}
      />
      {lines.length > 0 && (
        <Box>
          <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
            {piecesOfWorkLine(lines.length)}
          </Text>
          <VStack as="ul" align="stretch" gap={0.5} listStyleType="none" m={0} p={0}>
            {lines.map((line) => (
              <Text as="li" key={line.key} fontFamily="body" fontSize="sm" color="charcoal.600">
                {line.title}
                <Text as="span" color="fg.muted">
                  {" "}
                  · {line.kindLabel}
                  {line.dateText ? ` · ${line.dateText}` : ""}
                </Text>
              </Text>
            ))}
          </VStack>
        </Box>
      )}
    </VStack>
  );
}

/**
 * One graded row: the chevron (when it opens), the label, and the level
 * cells. Opens to its detail, or for a roll-up (Writing, Critical thinking) to its parts, each a row of
 * the same kind one step in.
 */
function GradedRow({
  row,
  gradeEquivalent,
  indent,
}: {
  row: GradedArea;
  gradeEquivalent: number | null;
  indent?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const opens = competencyRowOpens(row);
  const panelId = `parent-competency-${row.key}`;
  const cells = (
    <Grid templateColumns={AREA_COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
      {opens ? <Chevron open={open} /> : <Box />}
      <Text
        fontFamily="body"
        fontSize="sm"
        color="charcoal.600"
        minW={0}
        pl={indent ? 4 : 0}
        overflowWrap="normal"
        wordBreak="normal"
      >
        {row.label}
      </Text>
      <LevelCells row={row} gradeEquivalent={gradeEquivalent} />
    </Grid>
  );
  if (!opens) {
    return (
      <Box px={ROW_PX} py={1.5}>
        {cells}
      </Box>
    );
  }
  return (
    <>
      <RowButton
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        w="full"
        textAlign="left"
        px={ROW_PX}
        py={1.5}
        cursor="pointer"
        _hover={{ bg: "bg.subtle" }}
        _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
      >
        {cells}
      </RowButton>
      {open &&
        (row.traits !== undefined ? (
          <Box id={panelId}>
            {row.note && (
              <Box pl={DETAIL_PL} pr={ROW_PX} pb={2}>
                <LevelNote note={row.note} />
              </Box>
            )}
            {row.traits.map((trait) => (
              <Box key={trait.key} borderTopWidth="1px" borderColor="border.muted">
                <GradedRow row={trait} gradeEquivalent={gradeEquivalent} indent />
              </Box>
            ))}
          </Box>
        ) : (
          <CompetencyDetail row={row} id={panelId} indent={indent} />
        ))}
    </>
  );
}

/**
 * The roll-up line's words (`readingRollupLine`): the count phrase bold,
 * green when every counted area meets the grade, gray otherwise, as the Math
 * page's Common Core line colors its status. The thin line links "teachers"
 * to Messages, as the page's "ask {First}'s teachers" note does.
 */
function ReadingRollupText({ line, messagesHref }: { line: ReadingRollupLine; messagesHref?: string }) {
  if (line.kind === "thin") {
    return (
      <Text fontFamily="body" fontSize="sm" color="charcoal.700">
        {line.lead}
        {messagesHref ? (
          <Link href={messagesHref} style={{ color: "var(--chakra-colors-violet-600)", textDecoration: "underline" }}>
            {line.linkText}
          </Link>
        ) : (
          line.linkText
        )}
        {line.tail}
      </Text>
    );
  }
  return (
    <Text fontFamily="body" fontSize="sm" color="charcoal.700">
      {line.lead}{" "}
      <Text as="span" fontWeight="700" color={line.allMet ? "green.700" : "charcoal.700"}>
        {line.status}
      </Text>
      .
    </Text>
  );
}

/**
 * The page's reading and writing levels, drawn like the parent
 * Math table (`MatrixTable` in ParentMathPortrait.tsx): one row per area, the
 * level in half grades on the grade-relative wash, the distance in words, and
 * a chevron on a row that opens (`GradedRow`).
 */
function CompetencyAreasTable({
  competencies,
  firstName,
  messagesHref,
}: {
  competencies: ParentCompetencies;
  firstName: string;
  messagesHref?: string;
}) {
  // The title's month and the grade equivalent come from this clock; the
  // query never reads one.
  const asOfMs = useNow(60_000);
  const gradeEquivalent = gradeEquivalentFromRank(competencies.enrolledGradeRank, new Date(asOfMs));
  const dictation = dictationLine(firstName, competencies.dictates, competencies.areas);
  const rollup = readingRollupLine(
    firstName,
    asOfMs,
    competencies.enrolledGradeRank,
    gradeEquivalent,
    competencies.areas,
  );
  return (
    <Box>
      <Box borderWidth="1px" borderColor="border.default" borderRadius="lg" bg="bg.default" overflow="hidden">
        <Text fontFamily="body" fontSize="sm" color="fg.muted" px={{ base: 3, md: 4 }} pt={3} pb={2.5}>
          {competencyTitle(firstName, asOfMs, competencies.enrolledGradeRank, gradeEquivalent)}
        </Text>
        {competencies.areas.map((area) => (
          <Box key={area.key} borderTopWidth="1px" borderColor="border.muted">
            {area.status === "rated" ? (
              <Box px={ROW_PX} py={1.5}>
                <Grid templateColumns={AREA_COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
                  <Box />
                  <Text fontFamily="body" fontSize="sm" color="charcoal.600" minW={0} gridColumn="2 / -1">
                    {area.label}
                  </Text>
                </Grid>
                {/* Past the chevron column, a step in from the label. */}
                <VStack
                  align="stretch"
                  gap={0.5}
                  pb={1}
                  pl={{ base: "calc(0.875rem + 0.375rem + 0.75rem)", md: "calc(1rem + 0.5rem + 0.75rem)" }}
                >
                  {area.parts.map((part) => (
                    <Text key={part.key} fontFamily="body" fontSize="xs" color="fg.muted">
                      {part.label}: {competencyRatingLabel(part.rating)}
                    </Text>
                  ))}
                </VStack>
              </Box>
            ) : (
              <GradedRow row={area} gradeEquivalent={gradeEquivalent} />
            )}
          </Box>
        ))}
      </Box>
      {rollup && (
        <Box borderWidth="1px" borderColor="border.default" borderRadius="lg" bg="bg.default" px={4} py={3} mt={3}>
          <ReadingRollupText line={rollup} messagesHref={messagesHref} />
        </Box>
      )}
      <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={2}>
        Levels come from {firstName}&apos;s longer writing and answers to the tutor&apos;s questions. They rest on a few
        pieces of work, so they move in half grades.
        {ratedByTeacherLine(competencies.areas)}
      </Text>
      {dictation && (
        <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={1}>
          {dictation}
        </Text>
      )}
      {competencies.areas.some((a) => a.status === "level") && (
        <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={1}>
          {levelsSnapshotLine(firstName, levelsStartAt(competencies.areas))}
        </Text>
      )}
    </Box>
  );
}

export function ParentReadingWriting({
  data,
  scholarName,
  portfolioHref,
  messagesHref,
  note,
}: ParentReadingWritingProps) {
  const firstName = portraitFirstName(scholarName);
  if (data === undefined) {
    // The same spinner the Math page shows while its portrait loads.
    return (
      <Flex justify="center" py={10}>
        <Spinner size="md" color="violet.400" />
      </Flex>
    );
  }
  const phonics = data.phonicsPractice ?? null;
  // Drawn only when at least one area has a level; otherwise the cards below
  // already cover the page.
  const competencies = data.competencies.areas.some((a) => a.status === "level" || a.status === "rated")
    ? data.competencies
    : null;
  const empty = data.newWords === null && phonics === null && competencies === null;
  return (
    <VStack align="stretch" gap={4} maxW="720px">
      <Text fontFamily="body" fontSize="sm" color="fg.muted">
        {readingContextLine(firstName, data.windowStartsDay)}
      </Text>

      {competencies && (
        <CompetencyAreasTable competencies={competencies} firstName={firstName} messagesHref={messagesHref} />
      )}
      {data.newWords && <NewWordsCard newWords={data.newWords} firstName={firstName} />}
      {phonics && <PhonicsPracticeCard phonics={phonics} windowStartsDay={data.windowStartsDay} />}
      {data.newWords && portfolioHref && (
        <Text fontFamily="body" fontSize="sm" color="fg.muted">
          For {firstName}&apos;s finished work, see{" "}
          <Link href={portfolioHref} style={{ color: "var(--chakra-colors-violet-600)", textDecoration: "underline" }}>
            Portfolio
          </Link>
          .
        </Text>
      )}
      {empty && (
        <Card title="Just getting started">
          <Text fontFamily="body" fontSize="sm" color="charcoal.600" mt={1}>
            There&apos;s little of {firstName}&apos;s reading and writing to show here yet.
          </Text>
        </Card>
      )}

      {note(competencies !== null)}
    </VStack>
  );
}
