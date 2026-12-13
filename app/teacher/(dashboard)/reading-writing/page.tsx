"use client";

/**
 * Reading & writing — the class matrix for the Humanities competency
 * framework (shared/competencyFrameworks.ts): scholars across the top,
 * competencies down the side. The one-scholar view with evidence and
 * overrides lives on the scholar profile (CompetencyTable); this page only
 * compares a class.
 *
 * Who is shown comes from `useStudioScholarScope`, the same roster, scope and
 * enrolled-only filter the Math Skills studio uses, so a group reads the same
 * on both pages. The scope is URL state (`?scope=`, `?scholar=`), which the
 * Skills subject switch carries to Math and back; a teacher with a humanities
 * cohort opens on it.
 *
 * Clicking a cell opens its detail panel beside the matrix
 * (CompetencyCellPanel), the way the Math studio's matrix opens its cells. The
 * selection is local state, as on Math: it is not in the URL, and a scope
 * change that hides the selected scholar clears it.
 */

import { Suspense, useCallback, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { Box, Button, Flex, HStack, Spinner, Text } from "@chakra-ui/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { scholarSlug } from "@/convex/lib/channels";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";
import { useStudioScholarScope } from "@/hooks/useStudioScholarScope";
import { useDefaultGroupScope } from "@/hooks/useDefaultGroupScope";
import { useNow } from "@/hooks/useNow";
import { useScoredPaceByScholar } from "@/hooks/useScoredPaceByScholar";
import { useHandToAide } from "@/components/aide/DesignActivityButton";
import { Surface } from "@/components/ui/Surface";
import { EmptyState } from "@/components/ui/EmptyState";
import { COLUMN_HEADER_HEIGHT } from "@/components/hierarchy";
import { SkillsSubjectSwitch } from "@/components/skills/SkillsSubjectSwitch";
import { MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS } from "@/shared/paceLens";
import { LevelColoringLegend, useLevelColoring } from "@/components/skills/levelColoring";
import {
  CompetencyClassMatrix,
  type CompetencyMatrixCell,
} from "@/components/competency/CompetencyClassMatrix";
import {
  CompetencyCellPanel,
  type CompetencyCellSelection,
} from "@/components/competency/CompetencyCellPanel";
import {
  isScoringPending,
  MATRIX_SCORE_BATCH,
  scholarsNeedingScore,
  scoreButtonLabel,
  scoreConfirmText,
  type ScoringRequest,
} from "@/components/competency/competencyDisplay";
import { withInstitutionScope } from "@/lib/institutionLinks";
import { gradeEquivalentFromTag } from "@/shared/gradeEquivalent";
import { HUMANITIES, childrenOf } from "@/shared/competencyFrameworks";
import { MAX_MATRIX_SCHOLARS } from "@/shared/competencyLevels";

function ReadingWritingInner() {
  const router = useRouter();
  const params = useSearchParams();
  const inst = params.get("inst") ?? "";
  const [coloring, setColoring] = useLevelColoring();

  const [scope, setScope] = useState(params.get("scope") ?? "");
  const [scopeCameFromUrl] = useState(() => params.has("scope"));
  // `?scholar=` is shared with the Math studio, so the subject switch carries
  // a focused scholar across. A named scholar wins over the default group,
  // the same as on Math.
  const [focusScholar, setFocusScholar] = useState(params.get("scholar") ?? "");
  const [scholarCameFromUrl] = useState(() => !!params.get("scholar"));
  useDefaultGroupScope({
    enabled: !scopeCameFromUrl && !scholarCameFromUrl,
    subject: "humanities",
    // Like the Math studio: the filter starts enrolled-only and can't widen on apply.
    includeProgramGuests: false,
    apply: (id) => setScope((cur) => cur || id),
  });
  const writeParam = useCallback(
    (key: "scope" | "scholar", next: string, opts?: { replace?: boolean }) => {
      const q = new URLSearchParams(params.toString());
      if (next) q.set(key, next);
      else q.delete(key);
      const href = `/teacher/reading-writing${q.toString() ? `?${q}` : ""}`;
      if (opts?.replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [params, router],
  );
  const onSelectScope = useCallback(
    (next: string, opts?: { replace?: boolean }) => {
      setScope(next);
      writeParam("scope", next, opts);
    },
    [writeParam],
  );
  const onSelectScholar = useCallback(
    (next: string) => {
      setFocusScholar(next);
      writeParam("scholar", next, { replace: true });
    },
    [writeParam],
  );
  const { ctx, scopeButton } = useStudioScholarScope({
    scopeKey: scope,
    onSelectScope,
    scholar: focusScholar,
    onSelectScholar,
    showScopeButton: true,
  });

  const columns = useMemo(() => {
    const pool = ctx.effectiveScholar ? [ctx.effectiveScholar] : ctx.scopedScholars;
    return pool.slice(0, MAX_MATRIX_SCHOLARS);
  }, [ctx.effectiveScholar, ctx.scopedScholars]);
  const truncated = !ctx.effectiveScholar && ctx.scopedScholars.length > MAX_MATRIX_SCHOLARS;

  const columnIds = useMemo(() => columns.map((s) => s.id as Id<"users">), [columns]);
  const data = useQuery(
    api.competencyScores.forScholars,
    columnIds.length > 0 ? { scholarIds: columnIds, framework: HUMANITIES.key } : "skip",
  );
  // The Pace lens's readings, one query per scholar, read only while that lens is on.
  const scoredPaceByScholar = useScoredPaceByScholar(HUMANITIES.key, coloring === "pace" ? columnIds : null);
  const requestScore = useMutation(api.competencyScores.requestScore);
  const handToAide = useHandToAide();
  const now = useNow(30_000);
  const minuteNow = Math.floor(now / 60_000) * 60_000;

  // One selected cell at a time. A scope change that hides its scholar clears
  // it (adjusted during render, so the panel never shows a hidden scholar).
  const [selected, setSelected] = useState<CompetencyCellSelection | null>(null);
  const selectedScholar = selected ? columns.find((s) => s.id === selected.scholarId) : undefined;
  if (selected && !selectedScholar && !ctx.rosterLoading) setSelected(null);
  const selectedCompetency = selected
    ? HUMANITIES.competencies.find((c) => c.key === selected.competency)
    : undefined;
  const onSelectCell = useCallback(
    (scholarId: string, competency: string) =>
      setSelected((cur) =>
        cur?.scholarId === scholarId && cur.competency === competency ? null : { scholarId, competency },
      ),
    [],
  );
  // The selected scholar's full rows, only while a panel is open. Same
  // minute-rounded clock as the profile (T11), held across the minute tick.
  const full = useSmoothedQuery(
    api.competencyScores.forScholar,
    selectedScholar
      ? { scholarId: selectedScholar.id as Id<"users">, framework: HUMANITIES.key, asOfMs: minuteNow }
      : "skip",
    { resetKey: selectedScholar?.id ?? null },
  );
  const setOverride = useMutation(api.competencyScores.setOverride);
  const setRating = useMutation(api.competencyScores.setRating);

  const cellsByScholar = useMemo(() => {
    const map = new Map<string, Map<string, CompetencyMatrixCell>>();
    for (const row of data?.scholars ?? []) {
      map.set(row.scholarId, new Map(row.cells.map((cell) => [cell.competency, cell])));
    }
    return map;
  }, [data]);
  const lastScoredBy = useMemo(
    () => new Map((data?.scholars ?? []).map((row) => [row.scholarId as string, row.lastScoredAt])),
    [data],
  );
  const outdatedIds = useMemo(
    () => new Set((data?.scholars ?? []).filter((row) => row.outdated).map((row) => row.scholarId as string)),
    [data],
  );
  const asOf = useMemo(() => new Date(Math.floor(now / 60_000) * 60_000), [now]);
  const gradeEquivalentByScholar = useMemo(
    () => new Map(columns.map((s) => [s.id, gradeEquivalentFromTag(s.gradeLevel, asOf)])),
    [asOf, columns],
  );

  // Scoring: per-column requests, held until a newer pass lands or 5 minutes pass.
  const [requests, setRequests] = useState<Map<string, ScoringRequest>>(() => new Map());
  const [confirming, setConfirming] = useState(false);
  const [scoreMessage, setScoreMessage] = useState<string | null>(null);
  // After a click, a capped batch may leave scholars for the next one.
  const [ranOnce, setRanOnce] = useState(false);
  const scoringIds = useMemo(
    () =>
      new Set(
        columns
          .filter((s) => isScoringPending(requests.get(s.id), lastScoredBy.get(s.id) ?? null, now))
          .map((s) => s.id),
      ),
    [columns, lastScoredBy, now, requests],
  );
  const needingScore = useMemo(
    () =>
      data
        ? scholarsNeedingScore(
            columns
              .filter((s) => !scoringIds.has(s.id))
              .map((s) => ({
                scholarId: s.id,
                lastScoredAt: lastScoredBy.get(s.id) ?? null,
                outdated: outdatedIds.has(s.id),
              })),
            now,
          )
        : [],
    [columns, data, lastScoredBy, outdatedIds, now, scoringIds],
  );
  const toScore = useMemo(() => needingScore.slice(0, MATRIX_SCORE_BATCH), [needingScore]);

  const runScoring = async () => {
    setConfirming(false);
    setScoreMessage(null);
    setRanOnce(true);
    let refused = 0;
    for (const { scholarId, lastScoredAt } of toScore) {
      try {
        const result = await requestScore({ scholarId: scholarId as Id<"users"> });
        if (!result.scheduled) {
          refused += 1;
          continue;
        }
        setRequests((prev) => new Map(prev).set(scholarId, { at: Date.now(), baseline: lastScoredAt }));
      } catch {
        refused += 1;
      }
    }
    if (refused > 0) {
      setScoreMessage(`${refused} ${refused === 1 ? "scholar wasn't" : "scholars weren't"} scored. Try again in a little while.`);
    }
  };

  const profileHref = (scholar: (typeof columns)[number]) =>
    withInstitutionScope(`/teacher/scholars/${scholarSlug(scholar.username, scholar.id)}/map`, inst);
  const openProfile = (scholar: (typeof columns)[number]) => router.push(profileHref(scholar));


  const loading = ctx.rosterLoading || (columns.length > 0 && data === undefined);

  return (
    <Flex direction="column" h="full" minW={0} bg="gray.50" overflow="hidden">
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
      >
        <HStack gap={3} minW={0} flex={1}>
          <SkillsSubjectSwitch current="reading-writing" />
          {scopeButton}
        </HStack>
        <HStack gap={2} flexShrink={0}>
          {confirming ? (
            <>
              <Text fontFamily="heading" fontSize="sm" color="charcoal.600">
                {scoreConfirmText(toScore.length, needingScore.length)}
              </Text>
              <Button size="sm" colorPalette="violet" fontFamily="heading" onClick={runScoring}>
                Score
              </Button>
              <Button size="sm" variant="ghost" fontFamily="heading" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              {scoreMessage && (
                <Text fontFamily="heading" fontSize="sm" color="fg.muted">
                  {scoreMessage}
                </Text>
              )}
              <Button
                size="sm"
                variant="outline"
                fontFamily="heading"
                disabled={toScore.length === 0}
                title={toScore.length === 0 ? "Everyone shown was scored in the last week." : undefined}
                onClick={() => {
                  setScoreMessage(null);
                  setConfirming(true);
                }}
              >
                {scoreButtonLabel(needingScore.length, ranOnce)}
              </Button>
            </>
          )}
        </HStack>
      </Flex>

      <Flex flex={1} minH={0} overflow="hidden">
      <Box flex={1} minW={0} minH={0} overflow="auto" px={{ base: 3, md: 5 }} py={4}>
        <Text fontFamily="body" fontSize="sm" color="charcoal.500" mb={3}>
          Levels come from scholars&apos; longer writing and answers to the tutor&apos;s questions, read against Common Core
          grade-level expectations. Reading fluency and oral communication are rated by teachers.
        </Text>
        <Surface overflow="hidden">
          {loading ? (
            <Flex align="center" justify="center" py={12}>
              <Spinner size="sm" color="violet.500" />
            </Flex>
          ) : columns.length === 0 ? (
            <EmptyState title="No scholars in this group" hint="Choose another group, or All scholars." />
          ) : (
            <>
              {truncated && (
                <Text px={4} py={2} fontSize="xs" color="charcoal.500" borderBottomWidth="1px" borderColor="gray.100">
                  Showing the first {MAX_MATRIX_SCHOLARS} scholars. Choose a group for a narrower comparison.
                </Text>
              )}
              <Box overflow="auto" maxH="calc(100vh - 220px)">
                <CompetencyClassMatrix
                  framework={HUMANITIES}
                  scholars={columns}
                  cellsByScholar={cellsByScholar}
                  gradeEquivalentByScholar={gradeEquivalentByScholar}
                  scoringIds={scoringIds}
                  onOpenScholar={openProfile}
                  selected={selectedScholar ? selected : null}
                  onSelectCell={onSelectCell}
                  coloring={coloring}
                  scoredPaceByScholar={coloring === "pace" ? scoredPaceByScholar : undefined}
                />
              </Box>
              <LevelColoringLegend
                mode={coloring}
                onChange={setColoring}
                paceWindow={`between two scorings ${MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS}+ school months apart`}
              />
            </>
          )}
        </Surface>
      </Box>
      {selectedScholar && selectedCompetency && (
        <CompetencyCellPanel
          scholar={selectedScholar}
          orderedScholars={columns}
          competency={selectedCompetency}
          traits={childrenOf(HUMANITIES, selectedCompetency.key)}
          cellFor={(scholarId, key) => cellsByScholar.get(scholarId)?.get(key)}
          gradeEquivalent={gradeEquivalentByScholar.get(selectedScholar.id) ?? null}
          full={full}
          profileHref={profileHref(selectedScholar)}
          onSelect={setSelected}
          onSetOverride={async (scoreId, level, note) => {
            await setOverride({ scoreId, level, note });
          }}
          onSetRating={async (competency, rating, note) => {
            await setRating({
              scholarId: selectedScholar.id as Id<"users">,
              framework: HUMANITIES.key,
              competency,
              rating,
              note,
            });
          }}
          onAskAide={handToAide ? (seed) => handToAide(seed, () => setSelected(null)) : undefined}
        />
      )}
      </Flex>
    </Flex>
  );
}

export default function ReadingWritingPage() {
  return (
    <Suspense
      fallback={
        <Flex h="full" align="center" justify="center" bg="gray.50">
          <Spinner size="lg" color="violet.500" />
        </Flex>
      }
    >
      <ReadingWritingInner />
    </Suspense>
  );
}
