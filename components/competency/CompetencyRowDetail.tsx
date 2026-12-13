"use client";

/**
 * The body a competency opens to: the defended range and rationale, strengths
 * and weaknesses with the child's own lines, the pieces it rests on, what no
 * task has asked for yet, and the teacher's "Change level". The ONE rendering
 * of a scored competency's evidence (T1): the profile table opens a row to it
 * and the class matrix's side panel shows it for the selected cell.
 */

import { useState, type ReactNode } from "react";
import NextLink from "next/link";
import { useSearchParams } from "next/navigation";
import { Box, Button, Flex, Input, Link as ChakraLink, Text, VStack, type StackProps } from "@chakra-ui/react";
import { PencilSimpleLine } from "@phosphor-icons/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { CompetencyRow } from "@/convex/competencyScores";
import { FieldSelect } from "@/components/ui/FieldSelect";
import { TintedLevelCells } from "@/components/practice/TintedLevelCells";
import {
  LEVEL_CHOICES,
  andList,
  halfGradeText,
  halfYearsFromGrade,
  likelyRangeText,
  pieceHref,
  pieceLines,
} from "@/components/competency/competencyDisplay";

/** Set (or with `level: null`, clear) a teacher's level on a score row. */
export type SetCompetencyOverride = (
  scoreId: Id<"competencyScores">,
  level: number | null,
  note?: string,
) => Promise<void>;

/** "No data" across the level and distance columns of the caller's grid. */
function NoDataCell() {
  return (
    <Text gridColumn="span 2" fontFamily="body" fontSize="xs" color="fg.muted" textAlign="center">
      No data
    </Text>
  );
}

/**
 * A competency's level and distance on the tinted cells, or "No data". Spans
 * two columns of the caller's grid.
 */
export function CompetencyLevelCells({
  row,
  gradeEquivalent,
}: {
  row: Pick<CompetencyRow, "status" | "level" | "override">;
  gradeEquivalent: number | null;
}) {
  if (row.status !== "level" || row.level === null) return <NoDataCell />;
  return (
    <TintedLevelCells
      level={row.level}
      gradeEquivalent={gradeEquivalent}
      levelText={halfGradeText(row.level)}
      distance={gradeEquivalent !== null ? halfYearsFromGrade(row.level, gradeEquivalent) : null}
      levelMark={
        row.override ? (
          <Box as="span" display="inline-flex" ml={1} color="charcoal.400" verticalAlign="middle" title="Set by teacher" aria-label="set by teacher">
            <PencilSimpleLine size={11} weight="bold" aria-hidden />
          </Box>
        ) : undefined
      }
    />
  );
}

/** What none of the scholar's tasks has asked for yet; nothing when that list is empty. */
export function NotAskedFor({ items }: { items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <Box>
      <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={0.5}>
        Not asked for yet
      </Text>
      <Text fontFamily="body" fontSize="sm" color="charcoal.600">
        {andList(items)}
      </Text>
    </Box>
  );
}

/**
 * A strength or weakness: the point, then the child's own line under it.
 * `sourceOf` adds where a point comes from (a suggestion's take) after it.
 */
export function PointList<P extends { point: string; quote: string }>({
  title,
  points,
  sourceOf,
}: {
  title: string;
  points: readonly P[];
  sourceOf?: (point: P) => ReactNode;
}) {
  if (points.length === 0) return null;
  return (
    <Box>
      <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
        {title}
      </Text>
      <VStack as="ul" align="stretch" gap={2} listStyleType="none" m={0} p={0}>
        {points.map((p, i) => (
          <Box as="li" key={i}>
            <Text fontFamily="body" fontSize="sm" lineHeight="20px" color="charcoal.700">
              {p.point}
              {sourceOf?.(p)}
            </Text>
            {p.quote && (
              <Flex align="baseline" gap={1.5} mt={0.5} color="fg.muted" fontSize="xs">
                <Text as="span" fontFamily="body" flexShrink={0}>
                  For example:
                </Text>
                <Text as="span" fontFamily="body" fontSize="13px" color="charcoal.600">
                  “{p.quote}”
                </Text>
              </Flex>
            )}
          </Box>
        ))}
      </VStack>
    </Box>
  );
}

function ChangeLevel({
  row,
  onSetOverride,
}: {
  row: CompetencyRow;
  onSetOverride: SetCompetencyOverride;
}) {
  const [editing, setEditing] = useState(false);
  const [level, setLevel] = useState(String(row.level ?? 0));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (row.scoreId === null) return null;
  const scoreId = row.scoreId;

  const save = async (value: number | null) => {
    setSaving(true);
    setError(null);
    try {
      await onSetOverride(scoreId, value, value === null ? undefined : note.trim() || undefined);
      setEditing(false);
      setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the level.");
    } finally {
      setSaving(false);
    }
  };

  const quiet = { variant: "ghost" as const, size: "xs" as const, fontFamily: "heading", fontSize: "sm", color: "violet.700", px: 1.5 };

  return (
    <Box>
      {row.override && (
        <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
          Set by teacher{row.override.note ? `: ${row.override.note}` : ""}
          {row.modelLevel !== null ? ` · Rabbithole read ${halfGradeText(row.modelLevel)}` : ""}
        </Text>
      )}
      {editing ? (
        <Flex gap={2} align="center" wrap="wrap">
          <FieldSelect
            w="5.5rem"
            size="xs"
            value={level}
            onChange={setLevel}
            disabled={saving}
            fieldProps={{ "aria-label": "Level" }}
          >
            {LEVEL_CHOICES.map((c) => (
              <option key={c.value} value={String(c.value)}>
                {c.label}
              </option>
            ))}
          </FieldSelect>
          <Input
            size="xs"
            flex="1"
            minW="10rem"
            placeholder="Note (optional)"
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
            disabled={saving}
            fontFamily="body"
            fontSize="sm"
          />
          <Button {...quiet} onClick={() => save(Number(level))} loading={saving}>
            Save
          </Button>
          <Button {...quiet} color="charcoal.500" onClick={() => setEditing(false)} disabled={saving}>
            Cancel
          </Button>
        </Flex>
      ) : (
        <Flex gap={1} ml={-1.5}>
          <Button
            {...quiet}
            onClick={() => {
              setLevel(String(row.level ?? 0));
              setEditing(true);
            }}
          >
            Change level
          </Button>
          {row.override && (
            <Button {...quiet} color="charcoal.500" onClick={() => save(null)} loading={saving}>
              Clear
            </Button>
          )}
        </Flex>
      )}
      {error && (
        <Text fontFamily="body" fontSize="xs" color="red.600" mt={1}>
          {error}
        </Text>
      )}
    </Box>
  );
}

/** Whose pieces these are, for the links (from `forScholar`). */
export interface PieceSourceScholar {
  scholarId: string;
  scholarSlug: string;
}

/**
 * "Based on N pieces": each piece links to where a teacher reads it (its
 * session, or the scan's Portfolio), and says what kind of piece it is.
 */
function PieceList({ pieces, scholar }: { pieces: CompetencyRow["pieces"]; scholar: PieceSourceScholar }) {
  const inst = useSearchParams().get("inst") ?? null;
  const lines = pieceLines(pieces);
  if (lines.length === 0) return null;
  return (
    <Box>
      <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={1}>
        Based on {lines.length} {lines.length === 1 ? "piece" : "pieces"}
      </Text>
      <VStack as="ul" align="stretch" gap={0.5} listStyleType="none" m={0} p={0}>
        {lines.map((line) => {
          const href = pieceHref(line.link, scholar, inst);
          return (
            <Text as="li" key={line.key} fontFamily="body" fontSize="sm" color="charcoal.600">
              {href ? (
                <ChakraLink asChild color="violet.700" textDecoration="underline" textDecorationColor="violet.200" textUnderlineOffset="2px">
                  <NextLink href={href}>{line.title}</NextLink>
                </ChakraLink>
              ) : (
                line.title
              )}
              <Text as="span" color="fg.muted">
                {" "}
                · {line.kindLabel}
                {line.dateText ? ` · ${line.dateText}` : ""}
              </Text>
            </Text>
          );
        })}
      </VStack>
    </Box>
  );
}

/** The framework's quiet caveat on a level (`Competency.note`), when it has one. */
export function CompetencyNote({ note }: { note: string | null | undefined }) {
  if (!note) return null;
  return (
    <Text fontFamily="body" fontSize="xs" color="fg.muted">
      {note}
    </Text>
  );
}

export function CompetencyRowDetail({
  row,
  scholar,
  onSetOverride,
  showNote = true,
  ...stackProps
}: {
  row: CompetencyRow;
  scholar: PieceSourceScholar;
  onSetOverride: SetCompetencyOverride;
  /**
   * The framework's caveat. Off where the row opens under its roll-up, which
   * shows the caveat once for all its parts (the profile table); on where a
   * part is shown on its own (the class matrix's panel).
   */
  showNote?: boolean;
} & Omit<StackProps, "children">) {
  const range = likelyRangeText(row.low, row.high);
  return (
    <VStack align="stretch" gap={3} {...stackProps}>
      {(range || row.rationale) && (
        <Box>
          {range && (
            <Text fontFamily="heading" fontSize="sm" fontWeight="600" color="charcoal.700">
              {range}
            </Text>
          )}
          {row.rationale && (
            <Text fontFamily="body" fontSize="sm" color="charcoal.600" mt={range ? 0.5 : 0}>
              {row.rationale}
            </Text>
          )}
        </Box>
      )}
      {showNote && <CompetencyNote note={row.note} />}
      <PointList title="Strengths" points={row.strengths} />
      <PointList title="Weaknesses" points={row.weaknesses} />
      <PieceList pieces={row.pieces} scholar={scholar} />
      <NotAskedFor items={row.notElicited} />
      <ChangeLevel key={`${row.scoreId}-${row.override?.at ?? 0}`} row={row} onSetOverride={onSetOverride} />
    </VStack>
  );
}
