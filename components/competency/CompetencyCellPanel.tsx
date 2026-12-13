"use client";

/**
 * The right-hand panel a class-matrix cell opens (/teacher/reading-writing):
 * one scholar × one competency. It sits in the Math studio's panel shell
 * (`MasteryDetailFrame` at lg and up, the same end drawer below), with the
 * Math panels' scholar stepper, so the two matrices open their cells the same
 * way.
 *
 * - A scored leaf shows exactly what the profile table opens a row to
 *   (`CompetencyRowDetail`, the one rendering), under a way to the aide for
 *   the rest of the grade the scholar is working through.
 * - The Writing roll-up lists its traits with their levels; each switches the
 *   panel to that trait.
 * - A no-data cell says why, what no task has asked for, who else in view has
 *   no data there, and offers the aide an activity for all of them.
 * The panel words every aide request itself (`cellAideRequest`).
 * - A teacher-rated part (reading fluency's, oral communication's) shows the
 *   same rating control the profile opens it to (`RatingDetail`, with any
 *   suggestion from Decibel meter takes); a teacher-rated parent lists its
 *   parts with their ratings, each switching the panel to that part. Only a
 *   part suggested from takes that has neither a rating nor a suggestion
 *   offers the aide (a presenting activity); the others are a teacher's call.
 */

import { useEffect, type ReactNode } from "react";
import NextLink from "next/link";
import {
  Box,
  Button,
  Drawer,
  Flex,
  Grid,
  Link as ChakraLink,
  Portal,
  Spinner,
  Text,
  chakra,
  useBreakpointValue,
} from "@chakra-ui/react";
import { X } from "@phosphor-icons/react";
import type { RosterScholar } from "@/hooks/useScholarRoster";
import type { Competency } from "@/shared/competencyFrameworks";
import { MasteryDetailFrame, ScholarStepperHeader } from "@/components/practice/MathSkillsMasteryView";
import {
  CompetencyLevelCells,
  CompetencyNote,
  CompetencyRowDetail,
  NotAskedFor,
  type SetCompetencyOverride,
} from "@/components/competency/CompetencyRowDetail";
import type { CompetencyData } from "@/components/competency/CompetencyTable";
import {
  RatingDetail,
  RatingPill,
  RatingSummaryCells,
  type SetCompetencyRating,
} from "@/components/competency/CompetencyRating";
import {
  alsoNoDataText,
  cellAideRequest,
  cellHasLevel,
  NOT_RATED,
  cellNoDataReason,
  suggestedText,
  noDataReasonSentence,
  type AideRequest,
  type MatrixCellLike,
} from "@/components/competency/competencyDisplay";
import { DesignActivityButton } from "@/components/aide/DesignActivityButton";
import { effectiveLevel } from "@/shared/competencyLevels";
import { enrolledGradeRank } from "@/shared/gradeEquivalent";

/** One selected matrix cell. */
export interface CompetencyCellSelection {
  scholarId: string;
  competency: string;
}

const TraitButton = chakra("button");
// trait | level | distance — the profile table's columns, narrowed to the panel.
const TRAIT_COLUMNS = "minmax(0, 1fr) 3.25rem 7.5rem";

export interface CompetencyCellPanelProps {
  scholar: RosterScholar;
  /** The visible columns, for the stepper and the "also no data" line. */
  orderedScholars: readonly RosterScholar[];
  competency: Competency;
  /** The framework's competencies whose parent is `competency` (empty for a leaf). */
  traits: readonly Competency[];
  cellFor: (scholarId: string, key: string) => MatrixCellLike | undefined;
  gradeEquivalent: number | null;
  /** The selected scholar's full rows; undefined while loading. */
  full: CompetencyData | undefined;
  profileHref: string;
  onSelect: (next: CompetencyCellSelection | null) => void;
  onSetOverride: SetCompetencyOverride;
  /** Rate (or clear) a teacher-rated part for the selected scholar. */
  onSetRating: SetCompetencyRating;
  /**
   * Puts a request in the staff aide's composer; the panel words it
   * (`cellAideRequest`). Absent when the aide dock isn't mounted: the button
   * is then hidden.
   */
  onAskAide?: (seed: string) => void;
}

/** The selected cell's aide request, or null when it offers none or there's no aide. */
function cellAideRequestFor(props: CompetencyCellPanelProps): AideRequest | null {
  const { scholar, orderedScholars, competency, cellFor, full, onAskAide } = props;
  if (!onAskAide) return null;
  const asked = (s: RosterScholar) => ({
    fullName: s.name,
    enrolledGradeRank: enrolledGradeRank(s.gradeLevel),
    cell: cellFor(s.id, competency.key),
  });
  const fullRow = full?.rows.find((r) => r.competency === competency.key);
  const cellLevel = cellFor(scholar.id, competency.key)?.level ?? null;
  return cellAideRequest({
    competency,
    scholar: asked(scholar),
    level: fullRow ? effectiveLevel(fullRow) : cellLevel,
    inView: orderedScholars.map(asked),
  });
}

function Loading() {
  return (
    <Flex align="center" justify="center" gap={2} py={12}>
      <Spinner size="sm" color="violet.500" />
      <Text fontSize="sm" color="charcoal.400">
        Loading detail…
      </Text>
    </Flex>
  );
}

/** The body for a teacher-rated cell: a part's rating control, or the parent's parts. */
function TeacherRatedBody(props: CompetencyCellPanelProps) {
  const { scholar, competency, traits, cellFor, full, onSelect, onAskAide } = props;
  const request = cellAideRequestFor(props);
  if (traits.length > 0) {
    return (
      <Box>
        <Grid templateColumns="auto auto" mb={3} w="fit-content">
          <RatingSummaryCells summary={cellFor(scholar.id, competency.key)?.ratingSummary ?? null} />
        </Grid>
        <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
          Its parts
        </Text>
        {traits.map((part) => {
          const partCell = cellFor(scholar.id, part.key);
          const rating = partCell?.rating ?? null;
          const suggested = partCell?.suggestedRating ?? null;
          return (
            <TraitButton
              type="button"
              key={part.key}
              w="full"
              textAlign="left"
              py={1}
              cursor="pointer"
              borderTopWidth="1px"
              borderColor="border.muted"
              _hover={{ bg: "bg.subtle" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
              onClick={() => onSelect({ scholarId: scholar.id, competency: part.key })}
              aria-label={`Show ${part.label}`}
            >
              <Flex align="center" justify="space-between" gap={2} minH="40px">
                <Text fontFamily="body" fontSize="sm" color="charcoal.600" minW={0}>
                  {part.label}
                </Text>
                {rating === null ? (
                  <Text fontFamily="body" fontSize="xs" color="fg.muted">
                    {suggested !== null ? suggestedText(suggested) : NOT_RATED}
                  </Text>
                ) : (
                  <RatingPill rating={rating} />
                )}
              </Flex>
            </TraitButton>
          );
        })}
      </Box>
    );
  }
  if (full === undefined) return <Loading />;
  const fullRow = full.rows.find((r) => r.competency === competency.key);
  if (!fullRow) return null;
  return (
    <RatingDetail
      key={`${scholar.id}-${fullRow.competency}-${fullRow.rated?.at ?? 0}`}
      row={fullRow}
      onSetRating={props.onSetRating}
      scholar={full}
      onAskAide={request && onAskAide ? () => onAskAide(request.seed) : undefined}
    />
  );
}

function PanelBody(props: CompetencyCellPanelProps) {
  const { scholar, orderedScholars, competency, traits, cellFor, gradeEquivalent, full, onSelect, onAskAide } = props;
  const cell = cellFor(scholar.id, competency.key);
  const request = cellAideRequestFor(props);
  const askAide = request && onAskAide ? () => onAskAide(request.seed) : null;
  const scored = cellHasLevel(cell);
  const isRollup = traits.length > 0;
  const fullRow = full?.rows.find((r) => r.competency === competency.key);

  const index = orderedScholars.findIndex((s) => s.id === scholar.id);
  const step = (delta: number) => {
    if (orderedScholars.length < 2) return;
    const next = orderedScholars[(index + delta + orderedScholars.length) % orderedScholars.length];
    if (next) onSelect({ scholarId: next.id, competency: competency.key });
  };
  const also = scored
    ? null
    : alsoNoDataText(
        orderedScholars.map((s) => ({ id: s.id, name: s.name, hasLevel: cellHasLevel(cellFor(s.id, competency.key)) })),
        scholar.id,
      );

  const header = (
    <>
      <ScholarStepperHeader
        scholar={scholar}
        index={index}
        total={orderedScholars.length}
        subtitle={competency.label}
        imageSrc={scholar.image}
        onStep={step}
        showName={false}
      />
      <ChakraLink asChild fontFamily="heading" fontSize="sm" color="violet.700" mb={3} display="inline-block">
        <NextLink href={props.profileHref}>Open profile</NextLink>
      </ChakraLink>
    </>
  );

  if (competency.evidence === "teacher") {
    return (
      <Box p={4} data-testid="competency-cell-panel">
        {header}
        <TeacherRatedBody {...props} />
      </Box>
    );
  }

  let body: ReactNode;
  if (isRollup) {
    body = (
      <Box>
        {scored && competency.note && (
          <Box mb={3}>
            <CompetencyNote note={competency.note.teacher} />
          </Box>
        )}
        <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
          Its parts
        </Text>
        {traits.map((trait) => {
          const traitCell = cellFor(scholar.id, trait.key);
          const traitRow = full?.rows.find((r) => r.competency === trait.key);
          return (
            <TraitButton
              type="button"
              key={trait.key}
              w="full"
              textAlign="left"
              py={1}
              cursor="pointer"
              borderTopWidth="1px"
              borderColor="border.muted"
              _hover={{ bg: "bg.subtle" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
              onClick={() => onSelect({ scholarId: scholar.id, competency: trait.key })}
              aria-label={`Show ${trait.label}`}
            >
              <Grid templateColumns={TRAIT_COLUMNS} columnGap={1.5} alignItems="center" minH="40px">
                <Text fontFamily="body" fontSize="sm" color="charcoal.600" minW={0}>
                  {trait.label}
                </Text>
                <CompetencyLevelCells
                  row={{
                    status: traitCell?.status ?? "no_data",
                    level: traitCell?.level ?? null,
                    override: traitRow?.override ?? null,
                  }}
                  gradeEquivalent={gradeEquivalent}
                />
              </Grid>
            </TraitButton>
          );
        })}
      </Box>
    );
  } else if (scored) {
    body =
      full === undefined ? (
        <Loading />
      ) : fullRow && fullRow.status === "level" ? (
        <CompetencyRowDetail row={fullRow} scholar={full} onSetOverride={props.onSetOverride} />
      ) : (
        <Text fontFamily="body" fontSize="sm" color="charcoal.600">
          This level changed while you were looking. Close the panel and open the cell again.
        </Text>
      );
  } else {
    body = null;
  }

  return (
    <Box p={4} data-testid="competency-cell-panel">
      {header}

      {scored && (
        <Grid templateColumns="3.25rem 7.5rem" columnGap={1.5} mb={3} w="fit-content">
          <CompetencyLevelCells
            row={{
              status: cell?.status ?? "no_data",
              level: cell?.level ?? null,
              override: fullRow?.override ?? null,
            }}
            gradeEquivalent={gradeEquivalent}
          />
        </Grid>
      )}
      {scored && askAide && <DesignActivityButton mb={4} onClick={askAide} caption={request?.caption} />}

      {!scored && (
        <Box mb={3}>
          <Text fontFamily="body" fontSize="sm" color="charcoal.700">
            {noDataReasonSentence(cellNoDataReason(cell, competency.evidence))}
          </Text>
        </Box>
      )}

      {body}

      {!scored && (
        <Flex direction="column" gap={3} mt={isRollup ? 3 : 0}>
          <NotAskedFor items={cell?.notElicited ?? []} />
          {also && (
            <Text fontFamily="body" fontSize="sm" color="charcoal.600">
              {also}
            </Text>
          )}
          {askAide && <DesignActivityButton onClick={askAide} caption={request?.caption} />}
        </Flex>
      )}
    </Box>
  );
}

/**
 * The panel at lg and up, the end drawer below — the Math studio's split.
 * Escape closes it (outside a text field, where Escape belongs to the field).
 */
export function CompetencyCellPanel(props: CompetencyCellPanelProps) {
  const { onSelect } = props;
  const presentation = useBreakpointValue({ base: "drawer", lg: "panel" });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      onSelect(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSelect]);

  const body = <PanelBody {...props} />;
  return (
    <>
      <MasteryDetailFrame title={props.scholar.name} onClose={() => onSelect(null)}>
        {presentation === "drawer" ? null : body}
      </MasteryDetailFrame>
      <Drawer.Root
        open={presentation === "drawer"}
        onOpenChange={(details) => {
          if (!details.open) onSelect(null);
        }}
        placement="end"
        size="sm"
      >
        <Portal>
          <Drawer.Backdrop display={{ base: "block", lg: "none" }} />
          <Drawer.Positioner display={{ base: "flex", lg: "none" }}>
            <Drawer.Content bg="white">
              <Drawer.Header borderBottomWidth="1px" borderColor="gray.100">
                <Drawer.Title color="navy.600">{props.scholar.name}</Drawer.Title>
                <Drawer.CloseTrigger asChild>
                  <Button size="xs" variant="ghost" aria-label="Close detail panel">
                    <X size={15} />
                  </Button>
                </Drawer.CloseTrigger>
              </Drawer.Header>
              <Drawer.Body p={0}>{presentation === "drawer" ? body : null}</Drawer.Body>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>
    </>
  );
}
