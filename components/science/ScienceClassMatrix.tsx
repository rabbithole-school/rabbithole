"use client";

/**
 * The science class matrix (/teacher/science): scholars across the top, and
 * down the side the six science categories (Carl, Dec 2026).
 * Presentational: the page owns the roster scope, the queries and the scoring
 * requests.
 *
 * Content knowledge and understanding is a level read off the NGSS
 * expectations each scholar has shown (convex/scienceStandards.ts): the count
 * shown, in any order, placed where a scholar following the NGSS order would
 * be after that many (shared/scienceStanding.ts scienceLadderLevel). Under it,
 * open by default, physical, life, and earth and space science each get their
 * own level the same way, so a teacher sees which knowledge is there and which
 * isn't. Every level is drawn and coloured like the other categories' levels
 * (MatrixLevelReadout on the grade-relative wash), and a cell with nothing
 * shown reads "–" with no wash. A cell opens the scholar's expectations
 * (ScienceStrandPanel); a strand's name opens what nobody in the group has
 * shown yet (ScienceGroupGapsPanel). A red dot marks a strand cell with a
 * wrong idea on record.
 *
 * The other five categories are the Science competency framework
 * (shared/competencyFrameworks.ts SCIENCE), drawn with the Reading & writing
 * matrix's own rows (CompetencyMatrixRow): a half-grade level on the
 * grade-relative wash.
 * Each cell opens CompetencyCellPanel.
 */

import { Box, Flex, Text, chakra } from "@chakra-ui/react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { RosterScholar } from "@/hooks/useScholarRoster";
import { interactiveSurface, selectableSurface } from "@/components/practice/selectionStyle";
import { masteryLevelTint, paceTint, type LevelColoringMode } from "@/components/practice/masteryLevelColor";
import { formatPace, paceCellReadout, type PaceReading, type ScoredPaceReading } from "@/shared/paceLens";
import { MatrixLevelReadout } from "@/components/practice/MatrixLevelReadout";
import {
  CompetencyMatrixRow,
  GradeEquivalentRow,
  MATRIX_ROW_H,
  MATRIX_SCHOLAR_COL_W,
  MatrixHeaderRow,
  matrixGridTemplate,
  type CompetencyMatrixCell,
} from "@/components/competency/CompetencyClassMatrix";
import type { CompetencyCellSelection } from "@/components/competency/CompetencyCellPanel";
import { SCIENCE } from "@/shared/competencyFrameworks";
import { halfGradeText, halfStepDelta, toHalfGrade } from "@/shared/competencyLevels";
import {
  LADDER_STRANDS,
  scienceLadderLevel,
  scienceShownAtLevel,
  scienceStrandLabel,
  type BandTotals,
  type ScienceBand,
  type ScienceStrand,
} from "@/shared/scienceStanding";
import { ladderCellTitle } from "@/components/science/scienceDisplay";

export type ScienceMatrixData = FunctionReturnType<typeof api.scienceStandards.forScholars>;
export type ScienceMatrixCell = ScienceMatrixData["scholars"][number]["cells"][number];
export type ScienceTotal = ScienceMatrixData["totals"][number];

/** One selected content knowledge cell: a strand, or all of science (null). */
export interface ScienceCellSelection {
  scholarId: string;
  strand: ScienceStrand | null;
}

// Wide enough for "Observation, research and communication" on one line.
const LABEL_COL_W = 300;
const CONTENT_LABEL = "Content knowledge and understanding";

const CellButton = chakra("button");

export interface ScienceClassMatrixProps {
  scholars: readonly RosterScholar[];
  /** Band and strand cells by scholar id. A missing scholar reads as nothing shown. */
  cellsByScholar: ReadonlyMap<string, readonly ScienceMatrixCell[]>;
  /** How many expectations each band and strand pair has. */
  totals: readonly ScienceTotal[];
  /** Each scholar's grade equivalent (shared/gradeEquivalent.ts), null without a grade on file. */
  gradeEquivalentByScholar: ReadonlyMap<string, number | null>;
  onOpenScholar: (scholar: RosterScholar) => void;
  selected: ScienceCellSelection | null;
  onSelectCell: (scholarId: string, strand: ScienceStrand | null) => void;
  /** The strand whose group panel is open. */
  selectedGroupStrand: ScienceStrand | null;
  onSelectGroupStrand: (strand: ScienceStrand) => void;
  /** Category cells by scholar id, then competency key (competencyScores.forScholars). */
  categoryCells: ReadonlyMap<string, ReadonlyMap<string, CompetencyMatrixCell>>;
  /** Scholar ids whose column shows "Scoring…". */
  scoringIds: ReadonlySet<string>;
  selectedCategory: CompetencyCellSelection | null;
  onSelectCategoryCell: (scholarId: string, competency: string) => void;
  /** Whether the strands nested under content knowledge are open. */
  showStrands: boolean;
  onToggleStrands: () => void;
  /** The colour lens (components/skills/levelColoring.tsx); grade-relative by default. */
  coloring?: LevelColoringMode;
  /** The Pace lens's readings by scholar id (scienceStandards.paceForScholar),
   *  as each loads: a scholar missing from the map is still loading. */
  paceByScholar?: ReadonlyMap<string, SciencePace>;
  /** The categories' paces under the Pace lens (CompetencyClassMatrix's `scoredPaceByScholar`). */
  categoryPaceByScholar?: ReadonlyMap<string, ReadonlyMap<string, ScoredPaceReading>>;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One scholar's science pace: all of science, and each strand on the ladder. */
export interface SciencePace {
  overall: PaceReading | null;
  strands: ReadonlyMap<ScienceStrand, PaceReading>;
}

/** How many expectations each band holds, for one strand or (null) all of science. */
export function bandTotalsFor(totals: readonly ScienceTotal[], strand: ScienceStrand | null): BandTotals {
  const byBand = new Map<ScienceBand, number>();
  for (const t of totals) {
    if (strand !== null && t.strand !== strand) continue;
    byBand.set(t.band, (byBand.get(t.band) ?? 0) + t.total);
  }
  return (band) => byBand.get(band) ?? 0;
}

export function ScienceClassMatrix(props: ScienceClassMatrixProps) {
  const { scholars, showStrands, coloring = "gradeRelative" } = props;
  const gridTemplate = matrixGridTemplate(scholars.length, LABEL_COL_W);
  const minWidth = LABEL_COL_W + scholars.length * MATRIX_SCHOLAR_COL_W;

  return (
    <Box minW={`${minWidth}px`} data-testid="science-matrix">
      <MatrixHeaderRow
        scholars={scholars}
        gridTemplate={gridTemplate}
        scoringIds={props.scoringIds}
        onOpenScholar={props.onOpenScholar}
        testIdPrefix="science"
      />
      {coloring === "gradeRelative" && (
        <GradeEquivalentRow
          scholars={scholars}
          gridTemplate={gridTemplate}
          gradeEquivalentByScholar={props.gradeEquivalentByScholar}
        />
      )}

      <LadderRow {...props} strand={null} gridTemplate={gridTemplate} />
      {showStrands &&
        LADDER_STRANDS.map((strand) => (
          <LadderRow key={strand} {...props} strand={strand} gridTemplate={gridTemplate} />
        ))}

      {SCIENCE.competencies.map((competency) => (
        <CompetencyMatrixRow
          key={competency.key}
          framework={SCIENCE}
          competency={competency}
          scholars={scholars}
          gridTemplate={gridTemplate}
          cellsByScholar={props.categoryCells}
          gradeEquivalentByScholar={props.gradeEquivalentByScholar}
          selected={props.selectedCategory}
          onSelectCell={props.onSelectCategoryCell}
          coloring={coloring}
          scoredPaceByScholar={props.categoryPaceByScholar}
        />
      ))}
    </Box>
  );
}

/**
 * The label of the content knowledge row (a toggle for the strands, set like
 * the other categories with its arrow in the gutter) or of a strand (opens its
 * group panel, with its expectation count at the right).
 */
function LadderLabel({
  strand,
  total,
  showStrands,
  onToggleStrands,
  isGroupSelected,
  onSelectGroupStrand,
}: {
  strand: ScienceStrand | null;
  total: number;
  isGroupSelected: boolean;
} & Pick<ScienceClassMatrixProps, "showStrands" | "onToggleStrands" | "onSelectGroupStrand">) {
  const button =
    strand === null ? (
      <chakra.button
        type="button"
        onClick={onToggleStrands}
        aria-expanded={showStrands}
        display="flex"
        alignItems="center"
        gap={1.5}
        flex={1}
        minW={0}
        h="full"
        textAlign="left"
        color="charcoal.700"
        _hover={{ color: "violet.600" }}
        title={showStrands ? "Hide the strands" : "Show physical, life, and earth and space science"}
        data-testid="science-strands-toggle"
      >
        <Text as="span" fontSize="xs" color="charcoal.400" w="10px" flexShrink={0} aria-hidden>
          {showStrands ? "▾" : "▸"}
        </Text>
        <Text as="span" fontSize="sm" fontWeight="600" lineClamp={1}>
          {CONTENT_LABEL}
        </Text>
      </chakra.button>
    ) : (
      <chakra.button
        type="button"
        onClick={() => onSelectGroupStrand(strand)}
        aria-pressed={isGroupSelected}
        flex={1}
        minW={0}
        h="full"
        textAlign="left"
        fontSize="sm"
        lineClamp={1}
        color={isGroupSelected ? "violet.700" : "charcoal.700"}
        _hover={{ color: "violet.600", textDecoration: "underline" }}
        title="What nobody in this group has shown yet"
        data-testid={`science-group-${strand}`}
      >
        {scienceStrandLabel(strand)}
      </chakra.button>
    );
  return (
    <Flex
      position="sticky"
      left={0}
      zIndex={1}
      bg="white"
      h="full"
      align="center"
      justify="space-between"
      // The arrow sits in the gutter so the label lines up with the other categories.
      pl={strand === null ? "2px" : 8}
      pr={3}
      gap={2}
    >
      {button}
      {strand !== null && (
        <Text fontSize="xs" color="gray.400" fontVariantNumeric="tabular-nums">
          {total}
        </Text>
      )}
    </Flex>
  );
}

function LadderRow({
  scholars,
  cellsByScholar,
  totals,
  gradeEquivalentByScholar,
  selected,
  onSelectCell,
  selectedGroupStrand,
  onSelectGroupStrand,
  showStrands,
  onToggleStrands,
  strand,
  gridTemplate,
  coloring = "gradeRelative",
  paceByScholar,
}: ScienceClassMatrixProps & { strand: ScienceStrand | null; gridTemplate: string }) {
  const bandTotals = bandTotalsFor(totals, strand);
  const total = totals.reduce((sum, t) => sum + (strand === null || t.strand === strand ? t.total : 0), 0);
  const label = strand === null ? CONTENT_LABEL : scienceStrandLabel(strand);
  return (
    <Box
      display="grid"
      gridTemplateColumns={gridTemplate}
      alignItems="center"
      h={MATRIX_ROW_H}
      bg="white"
      borderBottomWidth="1px"
      borderColor="gray.100"
      data-testid={`science-row-${strand ?? "content"}`}
    >
      <LadderLabel
        strand={strand}
        total={total}
        showStrands={showStrands}
        onToggleStrands={onToggleStrands}
        isGroupSelected={strand !== null && selectedGroupStrand === strand}
        onSelectGroupStrand={onSelectGroupStrand}
      />
      {scholars.map((scholar) => {
        let shown = 0;
        let wrongIdea = 0;
        for (const cell of cellsByScholar.get(scholar.id) ?? []) {
          if (strand !== null && cell.strand !== strand) continue;
          shown += cell.shown;
          wrongIdea += cell.wrongIdea;
        }
        const gradeEquivalent = gradeEquivalentByScholar.get(scholar.id) ?? null;
        // Rounded to the half grade the cell prints, so the wash and the delta
        // agree with the number, as on the other rows.
        const level = shown > 0 ? toHalfGrade(scienceLadderLevel(shown, bandTotals)) : null;
        // Under the Pace lens: undefined while loading, null for nothing to read.
        const entry = coloring === "pace" ? paceByScholar?.get(scholar.id) : undefined;
        const pace: PaceReading | null | undefined =
          entry === undefined ? undefined : ((strand === null ? entry.overall : entry.strands.get(strand)) ?? null);
        const tint =
          coloring === "pace"
            ? paceTint(pace?.pace ?? null)
            : level === null
              ? null
              : masteryLevelTint(level, coloring === "gradeRelative" ? gradeEquivalent : null, coloring);
        const delta =
          coloring === "pace"
            ? pace === undefined
              ? null
              : pace?.pace != null
                ? formatPace(pace.pace)
                : "–"
            : coloring === "absolute" || level === null || gradeEquivalent === null
              ? null
              : halfStepDelta(level, gradeEquivalent);
        const isSelected = selected?.scholarId === scholar.id && selected.strand === strand;
        const levelTitle = ladderCellTitle({
          scholarName: scholar.name,
          label,
          shown,
          total,
          levelText: level === null ? null : halfGradeText(level),
          gradeEquivalentText: gradeEquivalent === null ? null : gradeEquivalent.toFixed(1),
          paceShown: gradeEquivalent === null ? null : scienceShownAtLevel(gradeEquivalent, bandTotals),
          // The content knowledge row leaves wrong ideas to the strands under it.
          wrongIdea: strand === null ? 0 : wrongIdea,
        });
        const title =
          coloring === "pace" && pace !== undefined
            ? `${levelTitle} ${capitalize(paceCellReadout("science", pace))}.`
            : levelTitle;
        return (
          <CellButton
            type="button"
            key={scholar.id}
            position="relative"
            display="flex"
            alignItems="center"
            justifyContent="center"
            w="100%"
            h={MATRIX_ROW_H}
            {...interactiveSurface}
            {...selectableSurface(isSelected)}
            // Flush cells, as on the other rows: the wash fills the cell.
            borderRadius={0}
            bg={isSelected ? "violet.50" : (tint ?? "white")}
            _hover={{ bg: "violet.50" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "violet.500", outlineOffset: "-2px" }}
            onClick={() => onSelectCell(scholar.id, strand)}
            title={title}
            aria-label={title}
            aria-pressed={isSelected}
            data-testid={`science-cell-${strand ?? "content"}-${scholar.id}`}
          >
            {level === null ? (
              <Text as="span" fontSize="sm" color="gray.400">
                –
              </Text>
            ) : (
              <MatrixLevelReadout levelText={halfGradeText(level)} delta={delta} secondLineInk={coloring === "pace"} />
            )}
            {strand !== null && wrongIdea > 0 && (
              <Box
                position="absolute"
                top="6px"
                right="6px"
                w="6px"
                h="6px"
                borderRadius="full"
                bg="red.400"
                aria-hidden
              />
            )}
          </CellButton>
        );
      })}
    </Box>
  );
}
