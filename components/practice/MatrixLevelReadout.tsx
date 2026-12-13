"use client";

import { Flex, Text } from "@chakra-ui/react";

// The heatmap cell number rides a light background wash, so it goes NEUTRAL —
// the wash carries the band, not the digit (spec §4). A dark navy from the app
// palette, chosen to clear WCAG AA on every tint. The Δ beneath it is a muted
// grey (tabular), and the grade-equivalent reference decimals a lighter grey still.
export const CELL_NUMBER_COLOR = "navy.700"; // neutral dark ink on any tint
export const CELL_DELTA_COLOR = "gray.600"; // muted signed Δ, AA on every age tint
export const GRADE_EQUIVALENT_COLOR = "gray.400"; // the quiet reference decimals

/**
 * The centred level + signed Δ a class-matrix cell draws on its wash: the
 * Math Skills matrix (one decimal) and the Reading & writing matrix (half
 * grades) both use it, so a level is drawn one way in every matrix (T1). The
 * caller picks the words; `delta` null omits the second line. Under the Pace
 * lens the second line is the pace ("1.4×"), set in the level's ink so it
 * reads on the purple washes (`secondLineInk`).
 */
export function MatrixLevelReadout({
  levelText,
  delta,
  secondLineInk = false,
}: {
  levelText: string;
  delta: string | null;
  secondLineInk?: boolean;
}) {
  return (
    <Flex direction="column" align="center" gap={0} lineHeight="1.1">
      <Text
        as="span"
        fontSize="sm"
        fontWeight="700"
        color={CELL_NUMBER_COLOR}
        fontVariantNumeric="tabular-nums"
      >
        {levelText}
      </Text>
      {delta !== null && (
        <Text
          as="span"
          fontSize="10.5px"
          fontWeight="700"
          color={secondLineInk ? CELL_NUMBER_COLOR : CELL_DELTA_COLOR}
          fontVariantNumeric="tabular-nums"
          letterSpacing="0.01em"
        >
          {delta}
        </Text>
      )}
    </Flex>
  );
}
