"use client";

/**
 * The colour lens every Skills class matrix shares (Math, Reading & writing,
 * Science): Grade-relative (greens), Absolute (blues) or Pace (purples), one
 * toggle and one key, so the three pages read the same way and the lens
 * carries across them in the URL (`?colorBy=level|pace`, kept by
 * SkillsSubjectSwitch). The washes themselves are
 * components/practice/masteryLevelColor.ts; this file is the control.
 */

import { useCallback, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Box, Flex, HStack, Text } from "@chakra-ui/react";
import { ViewToggle } from "@/components/ui/ViewToggle";
import {
  PACE_BANDS,
  masteryLevelTint,
  type LevelColoringMode,
} from "@/components/practice/masteryLevelColor";
import { CELL_NUMBER_COLOR } from "@/components/practice/MatrixLevelReadout";

/** The URL parameter the lens lives in; absent means grade-relative. */
export const LEVEL_COLORING_PARAM = "colorBy";

const PARAM_VALUE: Record<Exclude<LevelColoringMode, "gradeRelative">, string> = {
  absolute: "level",
  pace: "pace",
};

export function levelColoringFromParam(value: string | null): LevelColoringMode {
  if (value === PARAM_VALUE.absolute) return "absolute";
  if (value === PARAM_VALUE.pace) return "pace";
  return "gradeRelative";
}

/**
 * The lens, read from the URL and written back with a shallow replace, so a
 * shared or reloaded link keeps it. A click shows at once; when the URL moves
 * on its own (Back, Forward, a link) the lens follows it.
 */
export function useLevelColoring(): [LevelColoringMode, (next: LevelColoringMode) => void] {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromUrl = levelColoringFromParam(searchParams.get(LEVEL_COLORING_PARAM));
  const [mode, setMode] = useState<LevelColoringMode>(fromUrl);
  const [seenUrl, setSeenUrl] = useState<LevelColoringMode>(fromUrl);
  if (fromUrl !== seenUrl) {
    setSeenUrl(fromUrl);
    setMode(fromUrl);
  }
  const change = useCallback(
    (next: LevelColoringMode) => {
      setMode(next);
      const params = new URLSearchParams(window.location.search);
      if (next === "gradeRelative") params.delete(LEVEL_COLORING_PARAM);
      else params.set(LEVEL_COLORING_PARAM, PARAM_VALUE[next]);
      const query = params.toString();
      router.replace(query ? `?${query}` : "?", { scroll: false });
    },
    [router],
  );
  return [mode, change];
}

/** One key swatch: the actual cell wash, with a hairline so it shows on white. */
export function LegendSwatch({ bg }: { bg: string }) {
  return (
    <Box
      as="span"
      w="13px"
      h="13px"
      borderRadius="sm"
      bg={bg}
      borderWidth="1px"
      borderColor="blackAlpha.200"
      flex="0 0 auto"
    />
  );
}

export function LegendDivider() {
  return <Box w="1px" h="16px" bg="gray.200" flex="0 0 auto" />;
}

export function LevelColoringToggle({
  mode,
  onChange,
}: {
  mode: LevelColoringMode;
  onChange: (mode: LevelColoringMode) => void;
}) {
  return (
    <HStack gap={2} align="center">
      <Text as="span" fontWeight="700" color="charcoal.600">
        Color by
      </Text>
      <ViewToggle<LevelColoringMode>
        items={[
          { value: "gradeRelative", label: "Grade-relative" },
          { value: "absolute", label: "Absolute" },
          { value: "pace", label: "Pace" },
        ]}
        value={mode}
        onChange={onChange}
        ariaLabel="Color by"
        testId="mastery-coloring-toggle"
      />
    </HStack>
  );
}

/** A contiguous ramp bar: the sequential lenses' key (a different silhouette
 *  from grade-relative's spaced chips, itself a cue to which lens is on). */
function RampBar({ bands }: { bands: readonly { label: string; bg: string }[] }) {
  return (
    <Flex borderRadius="sm" overflow="hidden" borderWidth="1px" borderColor="gray.200" flex="0 0 auto">
      {bands.map((band) => (
        <Flex
          key={band.label}
          bg={band.bg}
          minW="38px"
          px={1}
          h="18px"
          align="center"
          justify="center"
          fontSize="10px"
          fontWeight="700"
          color={CELL_NUMBER_COLOR}
          whiteSpace="nowrap"
        >
          {band.label}
        </Flex>
      ))}
    </Flex>
  );
}

/** The active lens's key. `paceNote` puts an asterisk on the Pace key with
 *  the note beside it (science: no check-ins, SCIENCE_PACE_CAVEAT);
 *  `paceWindow` names what the pace is read over, the last school month by
 *  default (Reading & writing: two scorings months apart). */
export function LevelColoringKey({
  mode,
  paceNote,
  paceWindow = "in the last school month",
}: {
  mode: LevelColoringMode;
  paceNote?: string;
  paceWindow?: string;
}) {
  if (mode === "gradeRelative") {
    const swatches = [
      { label: "Behind", bg: masteryLevelTint(3, 4, "gradeRelative") ?? "white" },
      { label: "On grade", bg: masteryLevelTint(4, 4, "gradeRelative") ?? "white" },
      { label: "Ahead", bg: masteryLevelTint(5, 4, "gradeRelative") ?? "white" },
      { label: "Far ahead", bg: masteryLevelTint(6, 4, "gradeRelative") ?? "white" },
    ];
    return (
      <HStack gap={3} align="center" flexWrap="wrap">
        <Text as="span" fontWeight="700" color="charcoal.600">
          Δ vs. grade equivalent:
        </Text>
        {swatches.map((swatch) => (
          <HStack key={swatch.label} gap={1.5} align="center">
            <LegendSwatch bg={swatch.bg} />
            <Text as="span">{swatch.label}</Text>
          </HStack>
        ))}
      </HStack>
    );
  }
  if (mode === "absolute") {
    return (
      <HStack gap={2} align="center">
        <Text as="span" fontWeight="700" color="charcoal.600">
          Level (K–8):
        </Text>
        <RampBar
          bands={[
            { label: "K–1", bg: masteryLevelTint(1, null, "absolute") ?? "white" },
            { label: "2–3", bg: masteryLevelTint(2.5, null, "absolute") ?? "white" },
            { label: "4–5", bg: masteryLevelTint(4.5, null, "absolute") ?? "white" },
            { label: "6–7", bg: masteryLevelTint(6.5, null, "absolute") ?? "white" },
            { label: "8+", bg: masteryLevelTint(8, null, "absolute") ?? "white" },
          ]}
        />
      </HStack>
    );
  }
  return (
    <HStack gap={2} align="center" flexWrap="wrap">
      <Text as="span" fontWeight="700" color="charcoal.600">
        Learned {paceWindow}, per month of school{paceNote ? "*" : ""}:
      </Text>
      <RampBar bands={PACE_BANDS.map((band) => ({ label: band.label, bg: band.tint }))} />
      <Text as="span">1× is a grade a year. A dash: too little evidence yet, hover for why.</Text>
      {paceNote && <Text as="span">*{paceNote}</Text>}
    </HStack>
  );
}

/**
 * The legend strip under a matrix that has no legend of its own (Reading &
 * writing, Science): the lens toggle and the active key. Math's legend embeds
 * the same two pieces beside its mapping marks.
 */
export function LevelColoringLegend({
  mode,
  onChange,
  paceNote,
  paceWindow,
}: {
  mode: LevelColoringMode;
  onChange: (mode: LevelColoringMode) => void;
  /** An asterisked caveat on the Pace key (LevelColoringKey). */
  paceNote?: string;
  /** What the pace is read over (LevelColoringKey). */
  paceWindow?: string;
}) {
  return (
    <Flex
      align="center"
      gap={3}
      flexWrap="wrap"
      px={4}
      py={2}
      borderTopWidth="1px"
      borderColor="gray.100"
      bg="gray.50"
      fontSize="12.5px"
      color="charcoal.500"
      data-testid="level-coloring-legend"
    >
      <LevelColoringToggle mode={mode} onChange={onChange} />
      <LegendDivider />
      <LevelColoringKey mode={mode} paceNote={paceNote} paceWindow={paceWindow} />
    </Flex>
  );
}
