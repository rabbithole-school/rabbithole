"use client";

/**
 * Science — the class matrix for the six science categories (Carl,
 * Dec 2026): scholars across the top. Content knowledge and understanding is
 * a level read off the NGSS performance expectations each scholar has shown,
 * with physical, life, and earth and space science each getting their own
 * level under it (convex/scienceStandards.ts; the rules are in
 * shared/scienceStanding.ts).
 * The other five are the Science competency framework, scored like Reading &
 * writing from the scholar's science work (convex/competencyScores.ts). A
 * teacher's Change level wins over any of them, which matters most for
 * Inquiry and investigation: the record rarely shows a test run by hand.
 * Teacher-only; nothing parent-facing shows it yet (Andy, 2026-12-02).
 *
 * The scope (`?scope=`, `?scholar=`) works as on Math and Reading & writing,
 * through `useStudioScholarScope`, and the Skills subject switch carries it.
 * No subject cohort exists for science, so a teacher opens on their main
 * group.
 *
 * A content knowledge cell opens the scholar's expectations beside the matrix
 * (ScienceStrandPanel), where a teacher reads the notes behind each one and
 * takes off a tag that doesn't fit; a strand's name opens what nobody in the
 * group has shown yet (ScienceGroupGapsPanel); a category cell opens
 * CompetencyCellPanel, as on Reading & writing. Both science panels can hand
 * the aide a request for an activity that would cover the gaps. One panel at a
 * time. The selection, and whether the strands are open, are local state, as
 * on the other subjects. Scoring works as on Reading & writing: a teacher asks
 * for it with the Score button.
 */

import { Suspense, useCallback, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { Box, Button, Flex, HStack, Spinner, Text } from "@chakra-ui/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { scholarSlug } from "@/convex/lib/channels";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";
import { usePerScholarQuery } from "@/hooks/usePerScholarQuery";
import { useScoredPaceByScholar } from "@/hooks/useScoredPaceByScholar";
import { useStudioScholarScope } from "@/hooks/useStudioScholarScope";
import { useDefaultGroupScope } from "@/hooks/useDefaultGroupScope";
import { useNow } from "@/hooks/useNow";
import { useHandToAide } from "@/components/aide/DesignActivityButton";
import { Surface } from "@/components/ui/Surface";
import { EmptyState } from "@/components/ui/EmptyState";
import { COLUMN_HEADER_HEIGHT } from "@/components/hierarchy";
import { SkillsSubjectSwitch } from "@/components/skills/SkillsSubjectSwitch";
import { LevelColoringLegend, useLevelColoring } from "@/components/skills/levelColoring";
import {
  ScienceClassMatrix,
  type ScienceCellSelection,
  type ScienceMatrixCell,
  type SciencePace,
} from "@/components/science/ScienceClassMatrix";
import { ScienceGroupGapsPanel, ScienceStrandPanel } from "@/components/science/ScienceStrandPanel";
import type { CompetencyMatrixCell } from "@/components/competency/CompetencyClassMatrix";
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
import { MAX_MATRIX_SCHOLARS } from "@/shared/competencyLevels";
import { SCIENCE } from "@/shared/competencyFrameworks";
import { gradeEquivalentFromTag } from "@/shared/gradeEquivalent";
import { LADDER_STRANDS, type ScienceStrand } from "@/shared/scienceStanding";
import { MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS, PACE_READ_FAILED, SCIENCE_PACE_CAVEAT } from "@/shared/paceLens";

/** The Pace key's footnote: the content rows' caveat, then the categories' window. */
const SCIENCE_KEY_NOTE =
  `${SCIENCE_PACE_CAVEAT} The categories compare two scorings at least ` +
  `${MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS} school months apart.`;

function ScienceInner() {
  const router = useRouter();
  const params = useSearchParams();
  const inst = params.get("inst") ?? "";
  const [coloring, setColoring] = useLevelColoring();

  const [scope, setScope] = useState(params.get("scope") ?? "");
  const [scopeCameFromUrl] = useState(() => params.has("scope"));
  const [focusScholar, setFocusScholar] = useState(params.get("scholar") ?? "");
  const [scholarCameFromUrl] = useState(() => !!params.get("scholar"));
  useDefaultGroupScope({
    enabled: !scopeCameFromUrl && !scholarCameFromUrl,
    includeProgramGuests: false,
    apply: (id) => setScope((cur) => cur || id),
  });
  const writeParam = useCallback(
    (key: "scope" | "scholar", next: string, opts?: { replace?: boolean }) => {
      const q = new URLSearchParams(params.toString());
      if (next) q.set(key, next);
      else q.delete(key);
      const href = `/teacher/science${q.toString() ? `?${q}` : ""}`;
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
  const data = useQuery(api.scienceStandards.forScholars, columnIds.length > 0 ? { scholarIds: columnIds } : "skip");
  // The Pace lens's readings, read only while that lens is on.
  // The Pace lens's readings, one query per scholar (each stays inside its own
  // read limits), only while that lens is on. A scholar not in the map yet is
  // still loading.
  const paceScholarIds = coloring === "pace" ? columnIds : null;
  const paceResults = usePerScholarQuery(api.scienceStandards.paceForScholar, paceScholarIds);
  const categoryPaceByScholar = useScoredPaceByScholar(SCIENCE.key, paceScholarIds);
  const paceByScholar = useMemo(() => {
    const map = new Map<string, SciencePace>();
    for (const scholarId of paceScholarIds ?? []) {
      const result = paceResults[scholarId];
      if (result === undefined) continue;
      map.set(
        scholarId,
        result instanceof Error
          ? { overall: PACE_READ_FAILED, strands: new Map(LADDER_STRANDS.map((strand) => [strand, PACE_READ_FAILED])) }
          : result === null
            ? { overall: null, strands: new Map() }
            : { overall: result.overall, strands: new Map(result.strands.map((s) => [s.strand, s.pace])) },
      );
    }
    return map;
  }, [paceScholarIds, paceResults]);

  const categories = useQuery(
    api.competencyScores.forScholars,
    columnIds.length > 0 ? { scholarIds: columnIds, framework: SCIENCE.key } : "skip",
  );
  const [showStrands, setShowStrands] = useState(true);

  // One panel at a time: a content cell's, a strand's group panel, or a category cell's.
  const [selected, setSelected] = useState<ScienceCellSelection | null>(null);
  const [groupStrand, setGroupStrand] = useState<ScienceStrand | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<CompetencyCellSelection | null>(null);
  const selectedScholar = selected ? columns.find((s) => s.id === selected.scholarId) : undefined;
  const categoryScholar = selectedCategory ? columns.find((s) => s.id === selectedCategory.scholarId) : undefined;
  if (selected && !selectedScholar && !ctx.rosterLoading) setSelected(null);
  if (selectedCategory && !categoryScholar && !ctx.rosterLoading) setSelectedCategory(null);
  const competency = selectedCategory
    ? SCIENCE.competencies.find((c) => c.key === selectedCategory.competency)
    : undefined;
  const onSelectCell = useCallback((scholarId: string, strand: ScienceStrand | null) => {
    setSelectedCategory(null);
    setGroupStrand(null);
    setSelected((cur) => (cur?.scholarId === scholarId && cur.strand === strand ? null : { scholarId, strand }));
  }, []);
  const onSelectGroupStrand = useCallback((strand: ScienceStrand) => {
    setSelected(null);
    setSelectedCategory(null);
    setGroupStrand((cur) => (cur === strand ? null : strand));
  }, []);
  const onSelectCategoryCell = useCallback((scholarId: string, key: string) => {
    setSelected(null);
    setGroupStrand(null);
    setSelectedCategory((cur) =>
      cur?.scholarId === scholarId && cur.competency === key ? null : { scholarId, competency: key },
    );
  }, []);
  const strandData = useQuery(
    api.scienceStandards.forScholarStrand,
    selectedScholar && selected
      ? { scholarId: selectedScholar.id as Id<"users">, ...(selected.strand ? { strand: selected.strand } : {}) }
      : "skip",
  );
  const groupData = useQuery(
    api.scienceStandards.forGroupStrand,
    groupStrand && columnIds.length > 0 ? { scholarIds: columnIds, strand: groupStrand } : "skip",
  );
  const setTagRejected = useMutation(api.scienceStandards.setTagRejected);
  const closeGroupPanel = useCallback(() => setGroupStrand(null), []);
  const now = useNow(30_000);
  const minuteNow = Math.floor(now / 60_000) * 60_000;
  // The selected scholar's full category rows, only while a category panel is open.
  const full = useSmoothedQuery(
    api.competencyScores.forScholar,
    categoryScholar ? { scholarId: categoryScholar.id as Id<"users">, framework: SCIENCE.key, asOfMs: minuteNow } : "skip",
    { resetKey: categoryScholar?.id ?? null },
  );
  const setOverride = useMutation(api.competencyScores.setOverride);
  const setRating = useMutation(api.competencyScores.setRating);
  const requestScore = useMutation(api.competencyScores.requestScore);
  const handToAide = useHandToAide();

  const cellsByScholar = useMemo(
    () => new Map<string, readonly ScienceMatrixCell[]>((data?.scholars ?? []).map((row) => [row.scholarId, row.cells])),
    [data],
  );
  const totals = useMemo(() => data?.totals ?? [], [data]);
  const categoryCells = useMemo(() => {
    const map = new Map<string, Map<string, CompetencyMatrixCell>>();
    for (const row of categories?.scholars ?? []) {
      map.set(row.scholarId, new Map(row.cells.map((cell) => [cell.competency, cell])));
    }
    return map;
  }, [categories]);
  const lastScoredBy = useMemo(
    () => new Map((categories?.scholars ?? []).map((row) => [row.scholarId as string, row.lastScoredAt])),
    [categories],
  );
  const outdatedIds = useMemo(
    () => new Set((categories?.scholars ?? []).filter((row) => row.outdated).map((row) => row.scholarId as string)),
    [categories],
  );

  // Scoring, as on Reading & writing: per-column requests, held until a newer
  // pass lands or 5 minutes pass.
  const [requests, setRequests] = useState<Map<string, ScoringRequest>>(() => new Map());
  const [confirming, setConfirming] = useState(false);
  const [scoreMessage, setScoreMessage] = useState<string | null>(null);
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
      categories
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
    [categories, columns, lastScoredBy, outdatedIds, now, scoringIds],
  );
  const toScore = useMemo(() => needingScore.slice(0, MATRIX_SCORE_BATCH), [needingScore]);
  const runScoring = async () => {
    setConfirming(false);
    setScoreMessage(null);
    setRanOnce(true);
    let refused = 0;
    for (const { scholarId, lastScoredAt } of toScore) {
      try {
        const result = await requestScore({ scholarId: scholarId as Id<"users">, framework: SCIENCE.key });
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

  // A grade equivalent moves a tenth a month, so the moment the page opened is
  // fine for the content knowledge rows' wash.
  const asOf = useMemo(() => new Date(), []);
  const gradeEquivalentByScholar = useMemo(
    () => new Map(columns.map((s) => [s.id, gradeEquivalentFromTag(s.gradeLevel, asOf)])),
    [columns, asOf],
  );

  const profileHref = (scholar: (typeof columns)[number]) =>
    withInstitutionScope(`/teacher/scholars/${scholarSlug(scholar.username, scholar.id)}/map`, inst);
  const openProfile = (scholar: (typeof columns)[number]) => router.push(profileHref(scholar));

  const loading = ctx.rosterLoading || (columns.length > 0 && (data === undefined || categories === undefined));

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
          <SkillsSubjectSwitch current="science" />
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
            Content knowledge counts the NGSS expectations a scholar has shown, in any order, from notes on their tutor
            sessions and scanned work, and reads off the grade where a scholar following the NGSS order would be after
            that many: overall, then for physical, life, and earth and space science. Click a strand&apos;s name to see
            what nobody in the group has shown yet. The other categories are levels read from their science sessions
            and scans against NGSS grade expectations. For inquiry and investigation, those show the questions and
            plans a scholar talks through. They rarely show a test run by hand, so use Change level to set what
            you&apos;ve seen in the room. Scientific identity runs through all of them and stays in teachers&apos;
            notes.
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
                  <ScienceClassMatrix
                    scholars={columns}
                    cellsByScholar={cellsByScholar}
                    totals={totals}
                    gradeEquivalentByScholar={gradeEquivalentByScholar}
                    onOpenScholar={openProfile}
                    selected={selectedScholar ? selected : null}
                    onSelectCell={onSelectCell}
                    selectedGroupStrand={groupStrand}
                    onSelectGroupStrand={onSelectGroupStrand}
                    categoryCells={categoryCells}
                    scoringIds={scoringIds}
                    selectedCategory={categoryScholar ? selectedCategory : null}
                    onSelectCategoryCell={onSelectCategoryCell}
                    showStrands={showStrands}
                    onToggleStrands={() => setShowStrands((open) => !open)}
                    coloring={coloring}
                    paceByScholar={coloring === "pace" ? paceByScholar : undefined}
                    categoryPaceByScholar={coloring === "pace" ? categoryPaceByScholar : undefined}
                  />
                </Box>
                <LevelColoringLegend mode={coloring} onChange={setColoring} paceNote={SCIENCE_KEY_NOTE} />
              </>
            )}
          </Surface>
        </Box>
        {selectedScholar && selected && (
          <ScienceStrandPanel
            scholar={selectedScholar}
            orderedScholars={columns}
            strand={selected.strand}
            data={strandData}
            profileHref={profileHref(selectedScholar)}
            inst={inst}
            onSelect={setSelected}
            onSetRejected={async (observationId, standardId, rejected) => {
              await setTagRejected({ observationId, standardId, rejected });
            }}
            onAskAide={handToAide ? (seed) => handToAide(seed, () => setSelected(null)) : undefined}
          />
        )}
        {groupStrand && columns.length > 0 && (
          <ScienceGroupGapsPanel
            strand={groupStrand}
            scholars={columns}
            data={groupData}
            onClose={closeGroupPanel}
            onAskAide={handToAide ? (seed) => handToAide(seed, closeGroupPanel) : undefined}
          />
        )}
        {categoryScholar && competency && (
          <CompetencyCellPanel
            scholar={categoryScholar}
            orderedScholars={columns}
            competency={competency}
            traits={[]}
            cellFor={(scholarId, key) => categoryCells.get(scholarId)?.get(key)}
            gradeEquivalent={gradeEquivalentByScholar.get(categoryScholar.id) ?? null}
            full={full}
            profileHref={profileHref(categoryScholar)}
            onSelect={setSelectedCategory}
            onSetOverride={async (scoreId, level, note) => {
              await setOverride({ scoreId, level, note });
            }}
            onSetRating={async (key, rating, note) => {
              await setRating({
                scholarId: categoryScholar.id as Id<"users">,
                framework: SCIENCE.key,
                competency: key,
                rating,
                note,
              });
            }}
            onAskAide={handToAide ? (seed) => handToAide(seed, () => setSelectedCategory(null)) : undefined}
          />
        )}
      </Flex>
    </Flex>
  );
}

export default function SciencePage() {
  return (
    <Suspense
      fallback={
        <Flex h="full" align="center" justify="center" bg="gray.50">
          <Spinner size="lg" color="violet.500" />
        </Flex>
      }
    >
      <ScienceInner />
    </Suspense>
  );
}
