"use client";

import { Grid, Text } from "@chakra-ui/react";
import { masteryLevelTint } from "@/components/practice/masteryLevelColor";

/**
 * The two tinted cells a level gets in a one-scholar table: the level, and
 * its distance from the grade equivalent in words, on the teacher matrix's
 * grade-relative wash. The parent Math page and the reading and writing
 * competency table both draw a level this way, so it lives once (T1).
 *
 * Spans two columns of the caller's grid (as a subgrid). The caller decides
 * the words; the distance is green only for a real lead, gray otherwise, and
 * never wraps.
 */
export function TintedLevelCells({
  level,
  gradeEquivalent,
  levelText,
  distance,
  levelMark,
}: {
  level: number;
  gradeEquivalent: number | null;
  levelText: string;
  /** null when there is no grade equivalent to measure from. */
  distance: { text: string; ahead: boolean } | null;
  /** A small mark beside the level (e.g. "set by teacher"). */
  levelMark?: React.ReactNode;
}) {
  const tint = masteryLevelTint(level, gradeEquivalent, "gradeRelative") ?? undefined;
  return (
    <Grid gridColumn="span 2" templateColumns="subgrid" bg={tint} borderRadius="md" py={1.5} alignItems="center">
      <Text
        fontFamily="heading"
        fontSize="md"
        fontWeight="700"
        color="navy.700"
        fontVariantNumeric="tabular-nums"
        textAlign="center"
        whiteSpace="nowrap"
      >
        {levelText}
        {levelMark}
      </Text>
      <Text
        fontFamily="heading"
        fontSize={{ base: "xs", md: "sm" }}
        fontWeight="600"
        color={distance?.ahead ? "green.700" : "gray.600"}
        fontVariantNumeric="tabular-nums"
        textAlign="center"
        whiteSpace="nowrap"
      >
        {distance ? distance.text : "—"}
      </Text>
    </Grid>
  );
}
