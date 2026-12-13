"use client";

/**
 * The "Design an activity with the aide" button the Skills pages' panels show
 * for a gap, with the one quiet line that says what it covers. The request
 * itself comes from the page's own seed (designActivitySeed.ts words it).
 */

import type { ReactNode } from "react";
import { Button, Flex, Text, useBreakpointValue, type FlexProps } from "@chakra-ui/react";
import { useAideDockOptional } from "@/components/aide/AideDockProvider";
import { DESIGN_ACTIVITY_LABEL } from "@/components/aide/designActivitySeed";

/** Puts a request in the aide's composer; `close` closes the panel that asked when it would cover the aide. */
export type HandToAide = (seed: string, close?: () => void) => void;

/**
 * The aide hand-off, or undefined where no aide dock is mounted (the button
 * then hides). Below lg a panel is a modal drawer that would sit over the
 * aide, so handing a request over closes it there; at lg and up the panel
 * stays beside the aide.
 */
export function useHandToAide(): HandToAide | undefined {
  const aide = useAideDockOptional();
  const narrow = useBreakpointValue({ base: true, lg: false }) ?? false;
  if (!aide) return undefined;
  return (seed, close) => {
    aide.seedComposer(seed);
    if (narrow) close?.();
  };
}

export function DesignActivityButton({
  onClick,
  caption,
  testId,
  children = DESIGN_ACTIVITY_LABEL,
  ...flexProps
}: {
  onClick: () => void;
  /** What the request covers, e.g. "For the 6 grade 3 skills not shown yet." */
  caption?: string | null;
  testId?: string;
  /** The label, when a part asks for a particular kind of activity. */
  children?: ReactNode;
} & Omit<FlexProps, "children" | "onClick">) {
  return (
    <Flex direction="column" gap={1} align="flex-start" {...flexProps}>
      <Button size="sm" variant="outline" colorPalette="violet" fontFamily="heading" onClick={onClick} data-testid={testId}>
        {children}
      </Button>
      {caption && (
        <Text fontFamily="body" fontSize="xs" color="fg.muted">
          {caption}
        </Text>
      )}
    </Flex>
  );
}
