"use client";

import { useEffect, useState } from "react";
import { Box, Button, Flex, Grid, Spinner, Text, chakra } from "@chakra-ui/react";
import { CaretRight } from "@phosphor-icons/react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { CompetencyRow } from "@/convex/competencyScores";
import { Surface } from "@/components/ui/Surface";
import { competencyFor, frameworkFor } from "@/shared/competencyFrameworks";
import { competencyTitle, noDataAideSeed, shortDate } from "@/components/competency/competencyDisplay";
import {
  CompetencyLevelCells,
  CompetencyNote,
  CompetencyRowDetail,
  type SetCompetencyOverride,
} from "@/components/competency/CompetencyRowDetail";
import {
  RatingCells,
  RatingDetail,
  RatingSummaryCells,
  type SetCompetencyRating,
} from "@/components/competency/CompetencyRating";

/**
 * A scholar's reading and writing competencies against Common Core
 * grade-level expectations, drawn like the family Math page's table: one row
 * per competency, the level and its distance from the grade equivalent on the
 * matrix's wash. Writing opens to its six traits and Critical thinking to its
 * three parts (any framework parent opens to its children). A leaf with a level opens to
 * its evidence; a leaf with no data asks the staff aide for an activity that
 * would produce some. Reading fluency and Oral communication open to their
 * parts, which a teacher rates by hand (developing / in progress /
 * proficient): each opens to the rating control. Clarity and Delivery may
 * show a suggestion from Decibel meter takes ("Suggested: In progress") until
 * a teacher confirms or changes it; without one, the opened part offers the
 * aide a presenting activity. Teacher-facing only. Fed by `competencyScores.forScholar`.
 */

export type CompetencyData = FunctionReturnType<typeof api.competencyScores.forScholar>;

export type RequestScoreResult =
  | { scheduled: true; lastScoredAt: number | null }
  | { scheduled: false; reason: string; lastScoredAt: number | null };

export interface CompetencyTableProps {
  /** undefined while the query is in flight. */
  data: CompetencyData | undefined;
  firstName: string;
  fullName: string;
  /** Seeds the staff aide's composer; absent when there is no aide. */
  onSeedAide?: (text: string) => void;
  onRequestScore: () => Promise<RequestScoreResult>;
  onSetOverride: SetCompetencyOverride;
  /** Rate (or clear) a teacher-rated part for this scholar. */
  onSetRating: SetCompetencyRating;
}

// chevron | competency | level | distance — the Math page's matrix columns.
const COLUMNS = { base: "0.875rem minmax(0, 1fr) 4.25rem 6.5rem", md: "1rem minmax(0, 1fr) 4.5rem 10.5rem" };
/** How long "Scoring…" shows without newer rows before giving up. */
const SCORING_TIMEOUT_MS = 3 * 60 * 1000;

const RowButton = chakra("button");

const rowButtonProps = {
  type: "button" as const,
  w: "full",
  textAlign: "left" as const,
  px: { base: 3, md: 4 },
  py: 1.5,
  cursor: "pointer",
  _hover: { bg: "bg.subtle" },
  _focusVisible: { outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" },
};

function Chevron({ open }: { open: boolean }) {
  return (
    <Box color="fg.muted" display="flex" transform={open ? "rotate(90deg)" : undefined} transition="transform 0.15s">
      <CaretRight size={14} weight="bold" aria-hidden />
    </Box>
  );
}

function RowLabel({ label, indent }: { label: string; indent?: boolean }) {
  return (
    <Text fontFamily="body" fontSize="sm" color="charcoal.600" minW={0} pl={indent ? 4 : 0}>
      {label}
    </Text>
  );
}

function LeafDetail({
  row,
  data,
  id,
  indent,
  onSetOverride,
}: {
  row: CompetencyRow;
  data: CompetencyData;
  id: string;
  indent?: boolean;
  onSetOverride: CompetencyTableProps["onSetOverride"];
}) {
  return (
    <CompetencyRowDetail
      row={row}
      scholar={data}
      onSetOverride={onSetOverride}
      // A part's caveat shows once, under its open roll-up.
      showNote={!indent}
      id={id}
      pl={{ base: "calc(0.75rem + 0.875rem + 0.375rem)", md: "calc(1rem + 1rem + 0.5rem)" }}
      ml={indent ? 4 : 0}
      pr={{ base: 3, md: 4 }}
      pb={3}
    />
  );
}

function LeafRow({
  row,
  data,
  props,
  indent,
}: {
  row: CompetencyRow;
  data: CompetencyData;
  props: CompetencyTableProps;
  indent?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = `competency-${row.competency}`;

  if (row.evidence === "teacher") {
    const suggestedFrom = competencyFor(frameworkFor(data.framework), row.competency)?.suggestedFrom;
    const seed =
      props.onSeedAide && row.rating === null && row.suggestion === null
        ? noDataAideSeed({
            fullName: props.fullName,
            enrolledGradeRank: data.enrolledGradeRank,
            label: row.label,
            evidence: row.evidence,
            notElicited: [],
            reason: row.noDataReason,
            suggestedFrom,
          })
        : null;
    const { onSeedAide } = props;
    return (
      <>
        <RowButton {...rowButtonProps} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
          <Grid templateColumns={COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
            <Chevron open={open} />
            <RowLabel label={row.label} indent={indent} />
            <RatingCells rating={row.rating} suggestion={row.suggestion} />
          </Grid>
        </RowButton>
        {open && (
          <RatingDetail
            key={`${row.competency}-${row.rated?.at ?? 0}`}
            row={row}
            onSetRating={props.onSetRating}
            scholar={data}
            onAskAide={seed !== null && onSeedAide ? () => onSeedAide(seed) : undefined}
            id={panelId}
            pl={{ base: "calc(0.75rem + 0.875rem + 0.375rem)", md: "calc(1rem + 1rem + 0.5rem)" }}
            ml={indent ? 4 : 0}
            pr={{ base: 3, md: 4 }}
            pb={3}
          />
        )}
      </>
    );
  }

  const cells = (
    <Grid templateColumns={COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
      {row.status === "level" ? <Chevron open={open} /> : <Box />}
      <RowLabel label={row.label} indent={indent} />
      <CompetencyLevelCells row={row} gradeEquivalent={data.gradeEquivalent} />
    </Grid>
  );

  if (row.status !== "level") {
    const { onSeedAide } = props;
    const seed = onSeedAide
      ? noDataAideSeed({
          fullName: props.fullName,
          enrolledGradeRank: data.enrolledGradeRank,
          label: row.label,
          evidence: row.evidence,
          notElicited: row.notElicited,
          reason: row.noDataReason,
        })
      : null;
    if (!onSeedAide || seed === null) {
      return (
        <Box px={{ base: 3, md: 4 }} py={1.5}>
          {cells}
        </Box>
      );
    }
    return (
      <RowButton
        {...rowButtonProps}
        aria-label={`${row.label}: no data. Ask the aide for an activity that would show it.`}
        onClick={() => onSeedAide(seed)}
      >
        {cells}
      </RowButton>
    );
  }

  return (
    <>
      <RowButton {...rowButtonProps} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
        {cells}
      </RowButton>
      {open && <LeafDetail row={row} data={data} id={panelId} indent={indent} onSetOverride={props.onSetOverride} />}
    </>
  );
}

/**
 * A roll-up, opening to its children: Writing with its own level, Reading
 * fluency with how many of its parts are proficient.
 */
function RollupRow({
  row,
  childRows,
  data,
  props,
}: {
  row: CompetencyRow;
  childRows: CompetencyRow[];
  data: CompetencyData;
  props: CompetencyTableProps;
}) {
  const [open, setOpen] = useState(false);
  const panelId = `competency-${row.competency}-parts`;
  return (
    <>
      <RowButton {...rowButtonProps} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
        <Grid templateColumns={COLUMNS} columnGap={{ base: 1.5, md: 2 }} alignItems="center" minH="44px">
          <Chevron open={open} />
          <RowLabel label={row.label} />
          {row.evidence === "teacher" ? (
            <RatingSummaryCells summary={row.ratingSummary} />
          ) : (
            <CompetencyLevelCells row={row} gradeEquivalent={data.gradeEquivalent} />
          )}
        </Grid>
      </RowButton>
      {open && (
        <Box id={panelId}>
          {/* The caveat once for the roll-up and its parts, whenever any of them has a level. */}
          {row.note && (row.status === "level" || childRows.some((c) => c.status === "level")) && (
            <Box px={{ base: 3, md: 4 }} pl={{ base: "calc(0.75rem + 0.875rem + 0.375rem)", md: "calc(1rem + 1rem + 0.5rem)" }} pb={2}>
              <CompetencyNote note={row.note} />
            </Box>
          )}
          {childRows.map((child) => (
            <Box key={child.competency} borderTopWidth="1px" borderColor="border.muted">
              <LeafRow row={child} data={data} props={props} indent />
            </Box>
          ))}
        </Box>
      )}
    </>
  );
}

function ScoreFooter({ data, onRequestScore }: { data: CompetencyData; onRequestScore: CompetencyTableProps["onRequestScore"] }) {
  // The last-scored time a request was made against; "Scoring…" until a newer
  // pass lands or the timeout passes.
  const [pending, setPending] = useState<{ baseline: number | null } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const landed = pending !== null && data.lastScoredAt !== null && data.lastScoredAt > (pending.baseline ?? -1);
  const scoring = pending !== null && !landed;

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPending(null), SCORING_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  const request = async () => {
    setMessage(null);
    const baseline = data.lastScoredAt;
    setPending({ baseline });
    try {
      const result = await onRequestScore();
      if (!result.scheduled) {
        setPending(null);
        setMessage(result.reason);
      }
    } catch (e) {
      setPending(null);
      setMessage(e instanceof Error ? e.message : "Couldn't start scoring.");
    }
  };

  return (
    <Flex
      align="center"
      justify="space-between"
      gap={3}
      wrap="wrap"
      px={{ base: 3, md: 4 }}
      py={2.5}
      borderTopWidth="1px"
      borderColor="border.muted"
    >
      <Text fontFamily="body" fontSize="xs" color="fg.muted">
        {data.lastScoredAt !== null ? `Last scored ${shortDate(data.lastScoredAt)}` : "Not scored yet"}
      </Text>
      <Flex align="center" gap={3}>
        {message && (
          <Text fontFamily="body" fontSize="xs" color="fg.muted">
            {message}
          </Text>
        )}
        {scoring ? (
          <Flex align="center" gap={1.5}>
            <Spinner size="xs" color="violet.500" />
            <Text fontFamily="heading" fontSize="sm" color="charcoal.500">
              Scoring…
            </Text>
          </Flex>
        ) : (
          <Button variant="outline" size="xs" fontFamily="heading" fontSize="sm" onClick={request}>
            {data.lastScoredAt !== null ? "Update scores" : "Score now"}
          </Button>
        )}
      </Flex>
    </Flex>
  );
}

export function CompetencyTable(props: CompetencyTableProps) {
  const { data, firstName } = props;
  if (data === undefined) {
    return (
      <Surface>
        <Flex justify="center" py={10}>
          <Spinner size="md" color="violet.400" />
        </Flex>
      </Surface>
    );
  }
  const topLevel = data.rows.filter((r) => r.parent === null);
  return (
    <Box>
      <Surface overflow="hidden">
        <Text fontFamily="body" fontSize="sm" color="fg.muted" px={{ base: 3, md: 4 }} pt={3} pb={2.5}>
          {competencyTitle(firstName, data.asOfMs, data.enrolledGradeRank, data.gradeEquivalent)}
        </Text>
        {topLevel.map((row) => {
          const childRows = data.rows.filter((r) => r.parent === row.competency);
          return (
            <Box key={row.competency} borderTopWidth="1px" borderColor="border.muted">
              {childRows.length > 0 ? (
                <RollupRow row={row} childRows={childRows} data={data} props={props} />
              ) : (
                <LeafRow row={row} data={data} props={props} />
              )}
            </Box>
          );
        })}
        <ScoreFooter data={data} onRequestScore={props.onRequestScore} />
      </Surface>
      <Text fontFamily="body" fontSize="xs" color="fg.subtle" mt={2}>
        Levels come from {firstName}&apos;s longer writing and answers to the tutor&apos;s questions, read against Common
        Core grade-level expectations. Chat messages don&apos;t count. Reading fluency and oral communication are rated
        by teachers.
      </Text>
    </Box>
  );
}
