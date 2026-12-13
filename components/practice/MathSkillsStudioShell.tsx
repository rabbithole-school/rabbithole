"use client";

/**
 * MathSkillsStudioShell — the full-bleed shell for the Math Skills studio,
 * shared by BOTH lenses (Mastery and Content). It is the studio's twin of the
 * Units tab: a header band (title + lens toggle + the SAME consolidated
 * group/scholar scope picker the Scholars tab uses) over a
 * `CollapsibleRailLayout` whose left rail is the domain rail — so the domain
 * navigation is IDENTICAL across lenses, and either lens fills the width when
 * the rail is collapsed.
 *
 * The shell owns the roster + scope (group + drilled-in scholar) once, through
 * `useStudioScholarScope` (shared with the Reading & writing matrix), and hands
 * the resolved scope to the lens body via a render prop, so the Mastery body is
 * a pure content view. Content ignores the scope (content is cohort-agnostic),
 * so its scope controls are hidden — but it shares the rail.
 */

import { Box, Flex, HStack, Text } from "@chakra-ui/react";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { CollapsibleRailLayout } from "@/components/ui/CollapsibleRailLayout";
import { COLUMN_HEADER_HEIGHT } from "@/components/hierarchy";
import {
  MathSkillsDomainRail,
  ALL_DOMAINS_DOMAIN,
  FAST_MATH_DOMAIN,
} from "@/components/practice/MathSkillsDomainRail";
import {
  useStudioScholarScope,
  type StudioScopeContext,
} from "@/hooks/useStudioScholarScope";
import { ChartDonut, PencilSimple, Shapes } from "@phosphor-icons/react";
import { SkillsSubjectSwitch } from "@/components/skills/SkillsSubjectSwitch";

type PracticeDomain = { domain: string; label: string };
type MathSkillsLens = "mastery" | "content" | "manipulatives";

export type { StudioScopeContext } from "@/hooks/useStudioScholarScope";

export function MathSkillsStudioShell({
  lens,
  onLensChange,
  mayViewMastery,
  scopeKey,
  onSelectScope,
  scholar,
  onSelectScholar,
  domains,
  selectedDomain,
  onSelectDomain,
  children,
}: {
  lens: MathSkillsLens;
  onLensChange: (lens: MathSkillsLens) => void;
  mayViewMastery: boolean;
  scopeKey: string;
  /** `replace: true` marks an automatic correction — no history entry. */
  onSelectScope: (scopeKey: string, opts?: { replace?: boolean }) => void;
  scholar: string;
  onSelectScholar: (scholar: string) => void;
  domains: PracticeDomain[];
  selectedDomain: string;
  onSelectDomain: (domain: string) => void;
  children: (ctx: StudioScopeContext) => React.ReactNode;
}) {
  const isMastery = lens === "mastery";
  const { ctx, scopeButton } = useStudioScholarScope({
    scopeKey,
    onSelectScope,
    scholar,
    onSelectScholar,
    showScopeButton: isMastery,
  });

  const showRail = domains.length > 1 && lens !== "manipulatives";
  const isManipulatives = lens === "manipulatives";

  const selectedDomainLabel =
    selectedDomain === ALL_DOMAINS_DOMAIN
      ? "All domains"
      : selectedDomain === FAST_MATH_DOMAIN
        ? "Fast math"
      : (domains.find((entry) => entry.domain === selectedDomain)?.label ?? "");

  const content = children(ctx);

  // Header band — the Skills subject switch (Math · Reading & writing, shown
  // only to roles that can open both), then the selected domain name (a
  // content-column header, parallel to the rail's DOMAINS header) + the single scope button (Mastery only) on
  // the left cluster beside the title, and the lens toggle on the right. It
  // lives in the CONTENT column, NOT above the whole studio: neither the lens
  // toggle nor the scholar focus affects the domain rail, so the rail spans the
  // full height to the top and this band aligns with the rail's own DOMAINS
  // header (COLUMN_HEADER_HEIGHT). The scope control is ONE button here ("what /
  // whom am I looking at"), replacing the former standing pill row; the "Math
  // Skills" title is dropped (the Skills tab and subject switch name the surface). The
  // domain name is the ONE canonical title for the content column in BOTH
  // lenses, so Content no longer repeats it as a "<domain> coverage" heading
  // below. The durable math-group checkpoint lives HERE (next to the name)
  // rather than in a second panel or picker.
  const header = (
    <Flex
      px={{ base: 3, md: 5 }}
      align="center"
      justify="space-between"
      gap={3}
      h={COLUMN_HEADER_HEIGHT}
      minH={COLUMN_HEADER_HEIGHT}
      borderBottomWidth="1px"
      borderColor="gray.200"
      bg="white"
      flexShrink={0}
      userSelect="none"
    >
      <HStack gap={3} minW={0} flex={1} align="center">
        <SkillsSubjectSwitch current="math" />
        <Text
          fontFamily="heading"
          fontWeight="700"
          fontSize="sm"
          color="navy.600"
          lineClamp={1}
          minW={0}
          flexShrink={0}
        >
          {/* The Library spans every domain, so a domain name would misread as
              a filter — name the catalog instead. */}
          {isManipulatives ? "Manipulative library" : selectedDomainLabel}
        </Text>
        {scopeButton}
      </HStack>

      <HStack gap={2} align="center" flexShrink={0}>
        {/* Lens toggle. Content and Manipulatives are available to every
            curriculum role; Mastery is added only for teachers (the roster/
            scholar-scoped lens). The Library is a third lens rather than a new
            top-level tab — same room, different furniture, one click from the
            Content lens where authoring happens. */}
        <ViewToggle
          items={[
            ...(mayViewMastery
              ? [
                  {
                    value: "mastery",
                    label: "Mastery",
                    icon: <ChartDonut size={14} />,
                  },
                ]
              : []),
            {
              value: "content",
              label: "Content",
              icon: <PencilSimple size={14} />,
            },
            {
              value: "manipulatives",
              label: "Manipulatives",
              icon: <Shapes size={14} />,
            },
          ]}
          value={lens}
          onChange={(next) => onLensChange(next as MathSkillsLens)}
          ariaLabel="Math skills lens"
          testId="math-skills-lens"
        />
      </HStack>
    </Flex>
  );

  const body = (
    <Flex direction="column" h="full" minW={0}>
      {header}
      <Box flex={1} minH={0} overflow="hidden">
        {content}
      </Box>
    </Flex>
  );

  return (
    <Flex direction="column" h="full" minW={0} overflow="hidden" bg="gray.50">
      {/* Shared collapsible domain rail (full height, to the top) + the lens
          body (its own header band over the lens content). */}
      {showRail ? (
        <CollapsibleRailLayout
          railId="domains"
          expandAriaLabel="Expand domains"
          rail={({ collapse }) => (
            <MathSkillsDomainRail
              domains={domains}
              selectedDomain={selectedDomain}
              onSelectDomain={onSelectDomain}
              showAllDomainsOption
              showFastMathOption={isMastery}
              onCollapse={collapse}
            />
          )}
        >
          {body}
        </CollapsibleRailLayout>
      ) : (
        body
      )}
    </Flex>
  );
}
