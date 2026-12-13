"use client";

/**
 * The competency class matrix: scholars across the top, a framework's
 * competencies down the side, one tinted cell per pair. Reading & writing
 * (/teacher/reading-writing) shows it whole; the Science page
 * (ScienceClassMatrix) builds its grid from the same rows (`MatrixHeaderRow`,
 * `GradeEquivalentRow`, `CompetencyMatrixRow`) under its NGSS content rows.
 * Presentational — the page owns the roster scope, the query and the scoring
 * requests.
 *
 * It draws a level the way the Math Skills all-domains matrix does (the same
 * column header, the quiet "Grade equivalent" reference row, the
 * grade-relative wash and `MatrixLevelReadout`), in half grades. Every cell
 * is a button that selects it; the page opens the cell's detail panel beside
 * the matrix (`CompetencyCellPanel`), and the selected cell wears the Math
 * matrix's selection ring. A column heading opens the scholar's profile.
 *
 * Reading fluency's and oral communication's parts are rated by a teacher,
 * not placed on the grade scale: their cells show the rating word on its own
 * calm wash (`competencyRatingColors`, never the grade wash), or a quiet "Not
 * rated"; the parent rows show how many parts are proficient ("2/4"). An
 * unrated part with a suggestion from Decibel meter takes shows it in quiet
 * text on white ("Suggested" over "In progress"), never on the rating wash.
 */

import { Box, Flex, Text, chakra } from "@chakra-ui/react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { RosterScholar } from "@/hooks/useScholarRoster";
import {
  competencyRatingLabel,
  type Competency,
  type CompetencyFramework,
} from "@/shared/competencyFrameworks";
import { halfGradeText, halfStepDelta } from "@/shared/competencyLevels";
import {
  competencyRatingColors,
  masteryLevelTint,
  paceTint,
  type LevelColoringMode,
} from "@/components/practice/masteryLevelColor";
import { formatPace, scoredPaceCellReadout, type ScoredPaceReading } from "@/shared/paceLens";
import {
  GRADE_EQUIVALENT_COLOR,
  MatrixLevelReadout,
} from "@/components/practice/MatrixLevelReadout";
import { ScholarColumnHeader } from "@/components/practice/MathSkillsMasteryView";
import { interactiveSurface, selectableSurface } from "@/components/practice/selectionStyle";
import {
  NOT_RATED,
  cellHasLevel,
  matrixCellLabel,
  ratingCellLabel,
  ratingSummaryShort,
  suggestedCellLabel,
  suggestedText,
  ratingSummaryTitle,
} from "@/components/competency/competencyDisplay";
import type { CompetencyCellSelection } from "@/components/competency/CompetencyCellPanel";

export type CompetencyMatrixData = FunctionReturnType<typeof api.competencyScores.forScholars>;
export type CompetencyMatrixCell = CompetencyMatrixData["scholars"][number]["cells"][number];

// The Math matrix's geometry: a fixed label column, 72px scholar columns.
export const MATRIX_LABEL_COL_W = 260;
export const MATRIX_SCHOLAR_COL_W = 72;
const HEADER_H = "58px";
export const MATRIX_ROW_H = "44px";
const ROW_H = MATRIX_ROW_H;

/** The grid's columns: the label column, then one per scholar. */
export function matrixGridTemplate(scholarCount: number, labelWidth = MATRIX_LABEL_COL_W): string {
  return `${labelWidth}px repeat(${scholarCount}, ${MATRIX_SCHOLAR_COL_W}px)`;
}

const CellButton = chakra("button");

export interface CompetencyClassMatrixProps {
  framework: CompetencyFramework;
  scholars: readonly RosterScholar[];
  /** Cells by scholar id, then competency key. A missing scholar reads as no data. */
  cellsByScholar: ReadonlyMap<string, ReadonlyMap<string, CompetencyMatrixCell>>;
  gradeEquivalentByScholar: ReadonlyMap<string, number | null>;
  /** Scholar ids whose column shows "Scoring…". */
  scoringIds: ReadonlySet<string>;
  onOpenScholar: (scholar: RosterScholar) => void;
  /** The selected cell, or null. */
  selected: CompetencyCellSelection | null;
  /** Click a cell: select it, or with the selected cell, clear the selection. */
  onSelectCell: (scholarId: string, competency: string) => void;
  /** The colour lens (components/skills/levelColoring.tsx); grade-relative by default. */
  coloring?: LevelColoringMode;
  /**
   * Under the Pace lens, each scholar's scored paces by competency key
   * (convex/competencyScores.ts paceForScholar): a scholar missing from the
   * map is still loading; a part missing from a loaded scholar has none.
   */
  scoredPaceByScholar?: ReadonlyMap<string, ReadonlyMap<string, ScoredPaceReading>>;
}

function rowLabel(competency: Competency, indent: boolean) {
  return (
    <Box
      position="sticky"
      left={0}
      zIndex={1}
      bg="white"
      h="full"
      display="flex"
      alignItems="center"
      pl={indent ? 8 : 4}
      pr={2}
    >
      <Text fontSize="sm" fontWeight={indent ? "400" : "600"} color="charcoal.700" lineClamp={1}>
        {competency.label}
      </Text>
    </Box>
  );
}

export function CompetencyClassMatrix({
  framework,
  scholars,
  cellsByScholar,
  gradeEquivalentByScholar,
  scoringIds,
  onOpenScholar,
  selected,
  onSelectCell,
  coloring = "gradeRelative",
  scoredPaceByScholar,
}: CompetencyClassMatrixProps) {
  const gridTemplate = matrixGridTemplate(scholars.length);
  const minWidth = MATRIX_LABEL_COL_W + scholars.length * MATRIX_SCHOLAR_COL_W;

  return (
    <Box minW={`${minWidth}px`} data-testid="competency-matrix">
      <MatrixHeaderRow
        scholars={scholars}
        gridTemplate={gridTemplate}
        scoringIds={scoringIds}
        onOpenScholar={onOpenScholar}
        testIdPrefix="competency"
      />
      {coloring === "gradeRelative" && (
        <GradeEquivalentRow
          scholars={scholars}
          gridTemplate={gridTemplate}
          gradeEquivalentByScholar={gradeEquivalentByScholar}
        />
      )}
      {framework.competencies.map((competency) => (
        <CompetencyMatrixRow
          key={competency.key}
          framework={framework}
          competency={competency}
          scholars={scholars}
          gridTemplate={gridTemplate}
          cellsByScholar={cellsByScholar}
          gradeEquivalentByScholar={gradeEquivalentByScholar}
          selected={selected}
          onSelectCell={onSelectCell}
          coloring={coloring}
          scoredPaceByScholar={scoredPaceByScholar}
        />
      ))}
    </Box>
  );
}

/** The frozen header: avatar and first name per scholar, opening the profile; "Scoring…" while a pass runs. */
export function MatrixHeaderRow({
  scholars,
  gridTemplate,
  scoringIds,
  onOpenScholar,
  testIdPrefix,
}: {
  scholars: readonly RosterScholar[];
  gridTemplate: string;
  scoringIds?: ReadonlySet<string>;
  onOpenScholar: (scholar: RosterScholar) => void;
  testIdPrefix: string;
}) {
  return (
    <Box
      display="grid"
      gridTemplateColumns={gridTemplate}
      alignItems="center"
      h={HEADER_H}
      bg="gray.50"
      borderBottomWidth="1px"
      borderColor="gray.100"
      position="sticky"
      top={0}
      zIndex={3}
    >
      <Box position="sticky" left={0} zIndex={1} bg="gray.50" h="full" />
      {scholars.map((scholar) => (
        <ScholarColumnHeader
          key={scholar.id}
          scholar={scholar}
          selected={false}
          onSelect={() => onOpenScholar(scholar)}
          testId={`${testIdPrefix}-scholar-header-${scholar.id}`}
          title={`Open ${scholar.name}'s profile`}
        >
          {scoringIds?.has(scholar.id) && (
            <Text fontSize="2xs" color="violet.600" lineHeight="1">
              Scoring…
            </Text>
          )}
        </ScholarColumnHeader>
      ))}
    </Box>
  );
}

/** The quiet reference row every grade-relative wash is read against. */
export function GradeEquivalentRow({
  scholars,
  gridTemplate,
  gradeEquivalentByScholar,
}: {
  scholars: readonly RosterScholar[];
  gridTemplate: string;
  gradeEquivalentByScholar: ReadonlyMap<string, number | null>;
}) {
  return (
    <Box
      display="grid"
      gridTemplateColumns={gridTemplate}
      alignItems="center"
      h={ROW_H}
      bg="white"
      borderBottomWidth="2px"
      borderColor="gray.200"
    >
      <Box position="sticky" left={0} zIndex={1} bg="white" h="full" display="flex" alignItems="center" pl={4}>
        <Text fontSize="xs" fontWeight="600" color="gray.400">
          Grade equivalent
        </Text>
      </Box>
      {scholars.map((scholar) => {
        const gradeEquivalent = gradeEquivalentByScholar.get(scholar.id) ?? null;
        return (
          <Flex
            key={scholar.id}
            align="center"
            justify="center"
            title={
              gradeEquivalent === null
                ? `${scholar.name} · no grade on file`
                : `${scholar.name} · grade equivalent ${gradeEquivalent.toFixed(1)}`
            }
          >
            <Text as="span" fontSize="xs" color={GRADE_EQUIVALENT_COLOR} fontVariantNumeric="tabular-nums">
              {gradeEquivalent === null ? "—" : gradeEquivalent.toFixed(1)}
            </Text>
          </Flex>
        );
      })}
    </Box>
  );
}

/** One competency's row: its label, then a level or rating cell per scholar. */
export function CompetencyMatrixRow({
  framework,
  competency,
  scholars,
  gridTemplate,
  cellsByScholar,
  gradeEquivalentByScholar,
  selected,
  onSelectCell,
  coloring = "gradeRelative",
  scoredPaceByScholar,
}: Pick<
  CompetencyClassMatrixProps,
  | "framework"
  | "scholars"
  | "cellsByScholar"
  | "gradeEquivalentByScholar"
  | "selected"
  | "onSelectCell"
  | "coloring"
  | "scoredPaceByScholar"
> & { competency: Competency; gridTemplate: string }) {
  const indent = !!competency.parent;
  const cellFor = (scholarId: string, key: string) => cellsByScholar.get(scholarId)?.get(key);
  return (
    <Box
      display="grid"
      gridTemplateColumns={gridTemplate}
      alignItems="center"
      h={ROW_H}
      bg="white"
      borderBottomWidth="1px"
      borderColor="gray.100"
      data-testid={`competency-row-${competency.key}`}
    >
      {rowLabel(competency, indent)}
      {scholars.map((scholar) => {
        const cell = cellFor(scholar.id, competency.key);
        const isSelected = selected?.scholarId === scholar.id && selected.competency === competency.key;
        if (competency.evidence === "teacher") {
          const isParent = framework.competencies.some((c) => c.parent === competency.key);
          const rating = cell?.rating ?? null;
          const summary = cell?.ratingSummary ?? null;
          const suggested = !isParent && rating === null ? (cell?.suggestedRating ?? null) : null;
          const short = isParent ? ratingSummaryShort(summary) : null;
          const colors = !isParent && rating !== null ? competencyRatingColors(rating) : null;
          const words = isParent
            ? ratingSummaryTitle(summary)
            : rating === null
              ? suggested !== null
                ? `${NOT_RATED}. ${suggestedText(suggested)}`
                : NOT_RATED
              : competencyRatingLabel(rating);
          return (
            <CellButton
              type="button"
              key={scholar.id}
              display="flex"
              alignItems="center"
              justifyContent="center"
              w="100%"
              h={ROW_H}
              {...interactiveSurface}
              {...selectableSurface(isSelected)}
              borderRadius={0}
              bg={isSelected ? "violet.50" : (colors?.bg ?? "white")}
              _hover={{ bg: isSelected ? "violet.50" : colors ? "violet.50" : "gray.50" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
              onClick={() => onSelectCell(scholar.id, competency.key)}
              title={`${scholar.name} · ${competency.label}: ${words}`}
              aria-label={
                suggested !== null
                  ? suggestedCellLabel({ scholarName: scholar.name, competencyLabel: competency.label, rating: suggested })
                  : ratingCellLabel({
                      scholarName: scholar.name,
                      competencyLabel: competency.label,
                      rating,
                      ...(isParent ? { summary } : {}),
                    })
              }
              aria-pressed={isSelected}
              data-testid={`competency-cell-${competency.key}-${scholar.id}`}
            >
              {colors ? (
                <Text as="span" fontFamily="heading" fontSize="xs" fontWeight="600" color={colors.fg} lineHeight="1.1" textAlign="center">
                  {words}
                </Text>
              ) : suggested !== null ? (
                <Flex direction="column" align="center" gap={0} lineHeight="1.1">
                  <Text as="span" fontSize="2xs" color="gray.400">
                    Suggested
                  </Text>
                  <Text as="span" fontSize="xs" color="charcoal.500" textAlign="center">
                    {competencyRatingLabel(suggested)}
                  </Text>
                </Flex>
              ) : short ? (
                <Text as="span" fontFamily="heading" fontSize="sm" fontWeight="600" color="charcoal.700" fontVariantNumeric="tabular-nums">
                  {short}
                </Text>
              ) : (
                <Text as="span" fontSize="xs" color="gray.400">
                  {NOT_RATED}
                </Text>
              )}
            </CellButton>
          );
        }
        // The grade equivalent only colours and labels a cell under the
        // grade-relative lens.
        const relative = coloring === "gradeRelative";
        const gradeEquivalent = relative ? (gradeEquivalentByScholar.get(scholar.id) ?? null) : null;
        const level = cell && cellHasLevel(cell) ? cell.level : null;
        // Under the Pace lens: undefined while the scholar's paces load, null
        // for a part with no reading.
        const paces = coloring === "pace" ? scoredPaceByScholar?.get(scholar.id) : undefined;
        const pace = paces === undefined ? undefined : (paces.get(competency.key) ?? null);
        const tint =
          level === null
            ? undefined
            : coloring === "pace"
              ? (paceTint(pace?.pace ?? null) ?? undefined)
              : (masteryLevelTint(level, gradeEquivalent, coloring) ?? undefined);
        const delta =
          coloring === "pace"
            ? pace === undefined
              ? null
              : pace?.pace != null
                ? formatPace(pace.pace)
                : "–"
            : level === null || gradeEquivalent === null
              ? null
              : halfStepDelta(level, gradeEquivalent);
        const title =
          level === null
            ? `${scholar.name} · ${competency.label}: no data`
            : coloring === "pace"
              ? `${scholar.name} · ${competency.label}: ${halfGradeText(level)}${pace === undefined ? "" : `; ${scoredPaceCellReadout(pace)}`}`
              : `${scholar.name} · ${competency.label}: ${halfGradeText(level)}${delta ? ` (${delta} vs. grade equivalent)` : ""}`;
        return (
          <CellButton
            type="button"
            key={scholar.id}
            display="flex"
            alignItems="center"
            justifyContent="center"
            w="100%"
            h={ROW_H}
            {...interactiveSurface}
            {...selectableSurface(isSelected)}
            // Flush cells, as on the Math matrix: the wash fills the cell
            // and the selection ring draws in place (border-box).
            borderRadius={0}
            bg={isSelected ? "violet.50" : (tint ?? "white")}
            _hover={{ bg: isSelected ? "violet.50" : level === null ? "gray.50" : "violet.50" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
            onClick={() => onSelectCell(scholar.id, competency.key)}
            title={title}
            aria-label={matrixCellLabel({
              scholarName: scholar.name,
              competencyLabel: competency.label,
              level,
              gradeEquivalent,
            })}
            aria-pressed={isSelected}
            data-testid={`competency-cell-${competency.key}-${scholar.id}`}
          >
            {level === null ? (
              <Text as="span" fontSize="xs" color="gray.400">
                No data
              </Text>
            ) : (
              <MatrixLevelReadout levelText={halfGradeText(level)} delta={delta} secondLineInk={coloring === "pace"} />
            )}
          </CellButton>
        );
      })}
    </Box>
  );
}
