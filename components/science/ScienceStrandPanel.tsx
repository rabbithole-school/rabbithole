"use client";

/**
 * The right-hand panels of the science matrix (/teacher/science).
 *
 * ScienceStrandPanel, from a content knowledge cell: one scholar × one strand
 * (or all of science). Their level and how it was reached, then every
 * expectation grouped by state (shown, wrong idea on record, seen below the
 * bar, not seen yet), each with the notes the tagger linked to it and a link
 * to the session or scan. This is where a teacher checks the tagger: "Doesn't
 * fit" on a note takes that expectation's tag off that note, a re-tag
 * included, and "Put back" undoes it (scienceStandards.setTagRejected).
 * "Design an activity with the aide" asks for an activity covering what they
 * haven't shown in their own grade (or the next band up once that's done).
 *
 * ScienceGroupGapsPanel, from a strand's name: the expectations nobody in the
 * visible group has shown yet, across the group's grades, with the same aide
 * button for one activity that covers several.
 *
 * Same shell as the Reading & writing and Math panels: `MasteryDetailFrame`
 * at lg and up, the end drawer below.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import NextLink from "next/link";
import {
  Box,
  Button,
  Drawer,
  Flex,
  Link as ChakraLink,
  Portal,
  Spinner,
  Text,
  useBreakpointValue,
} from "@chakra-ui/react";
import { X } from "@phosphor-icons/react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { RosterScholar } from "@/hooks/useScholarRoster";
import { scholarPath, scholarSlug, sessionPath } from "@/convex/lib/channels";
import { withInstitutionScope } from "@/lib/institutionLinks";
import { MasteryDetailFrame, ScholarStepperHeader } from "@/components/practice/MathSkillsMasteryView";
import { DesignActivityButton } from "@/components/aide/DesignActivityButton";
import { halfGradeText } from "@/shared/competencyLevels";
import {
  SCIENCE_BANDS,
  scienceBandForGrade,
  scienceBandLabel,
  scienceLadderLevel,
  scienceStrandLabel,
  type ExpectationState,
  type ScienceBand,
  type ScienceStrand,
} from "@/shared/scienceStanding";
import {
  STATE_SECTIONS,
  bandSpanText,
  bandSummary,
  groupBandSpan,
  groupGapsAideSeed,
  noteDetail,
  scholarGapBand,
  scholarGapsAideSeed,
} from "@/components/science/scienceDisplay";
import type { ScienceCellSelection } from "@/components/science/ScienceClassMatrix";
import { paceCellReadout } from "@/shared/paceLens";

export type ScienceStrandData = FunctionReturnType<typeof api.scienceStandards.forScholarStrand>;
type ExpectationRow = ScienceStrandData["expectations"][number];
type NoteRow = ExpectationRow["notes"][number];
export type ScienceGroupStrandData = FunctionReturnType<typeof api.scienceStandards.forGroupStrand>;

export type SetScienceTagRejected = (
  observationId: Id<"masteryObservations">,
  standardId: Id<"standards">,
  rejected: boolean,
) => Promise<void>;

export interface ScienceStrandPanelProps {
  scholar: RosterScholar;
  /** The visible columns, for the stepper. */
  orderedScholars: readonly RosterScholar[];
  /** A strand, or null for all of science. */
  strand: ScienceStrand | null;
  /** The strand's expectations and notes; undefined while loading. */
  data: ScienceStrandData | undefined;
  profileHref: string;
  inst: string;
  onSelect: (next: ScienceCellSelection | null) => void;
  onSetRejected: SetScienceTagRejected;
  /** Puts a request in the staff aide's composer; absent without the aide. */
  onAskAide?: (seed: string) => void;
}


/** How many expectations each band holds among `rows`, for the ladder. */
function rowBandTotals(rows: readonly { band: ScienceBand }[]) {
  const byBand = new Map<ScienceBand, number>();
  for (const row of rows) byBand.set(row.band, (byBand.get(row.band) ?? 0) + 1);
  return (band: ScienceBand) => byBand.get(band) ?? 0;
}

function NoteLine({
  note,
  standardId,
  scholar,
  inst,
  onSetRejected,
}: {
  note: NoteRow;
  standardId: Id<"standards">;
  scholar: RosterScholar;
  inst: string;
  onSetRejected: SetScienceTagRejected;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const link = note.sessionId
    ? { href: sessionPath(note.sessionId, scholar.id), label: "Open session" }
    : note.portfolioItemId
      ? {
          href: withInstitutionScope(scholarPath(scholarSlug(scholar.username, scholar.id), "portfolio"), inst),
          label: "Open portfolio",
        }
      : null;
  const toggle = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await onSetRejected(note.id, standardId, !note.removed);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box py={2} pl={3} borderTopWidth="1px" borderColor="border.muted" data-testid={`science-note-${note.id}`}>
      <Text
        fontFamily="body"
        fontSize="sm"
        color={note.removed ? "charcoal.400" : "charcoal.600"}
        textDecoration={note.removed ? "line-through" : undefined}
      >
        {note.evidenceSummary}
      </Text>
      <Flex align="center" justify="space-between" gap={2} mt={1}>
        <Text fontFamily="body" fontSize="xs" color="fg.muted" minW={0}>
          {note.removed ? "Taken off · " : ""}
          {noteDetail(note)}
          {link && (
            <>
              {" · "}
              <ChakraLink asChild color="violet.700">
                <NextLink href={link.href}>{link.label}</NextLink>
              </ChakraLink>
            </>
          )}
        </Text>
        <Button
          size="xs"
          variant="ghost"
          fontFamily="heading"
          fontSize="sm"
          flexShrink={0}
          disabled={busy}
          onClick={toggle}
          title={note.removed ? "Link this note to the expectation again" : "This note doesn't show this expectation"}
        >
          {note.removed ? "Put back" : "Doesn't fit"}
        </Button>
      </Flex>
      {failed && (
        <Text fontFamily="body" fontSize="xs" color="red.600" mt={1}>
          That didn&apos;t save. Try again.
        </Text>
      )}
    </Box>
  );
}

function ExpectationBlock({
  row,
  scholar,
  inst,
  onSetRejected,
}: {
  row: ExpectationRow;
  scholar: RosterScholar;
  inst: string;
  onSetRejected: SetScienceTagRejected;
}) {
  return (
    <Box mb={4} data-testid={`science-expectation-${row.code}`}>
      <Text fontFamily="body" fontSize="xs" color="gray.500" fontVariantNumeric="tabular-nums">
        {row.code} · {scienceBandLabel(row.band)}
      </Text>
      <Text fontFamily="body" fontSize="sm" fontWeight="500" color="charcoal.800" mb={1}>
        {row.description}
      </Text>
      {row.notes.map((note) => (
        <NoteLine
          key={note.id}
          note={note}
          standardId={row.standardId}
          scholar={scholar}
          inst={inst}
          onSetRejected={onSetRejected}
        />
      ))}
    </Box>
  );
}

function PanelBody(props: ScienceStrandPanelProps) {
  const { scholar, orderedScholars, strand, data, onSelect, onAskAide } = props;
  const [showUnseen, setShowUnseen] = useState(false);
  const index = orderedScholars.findIndex((s) => s.id === scholar.id);
  const step = (delta: number) => {
    if (orderedScholars.length < 2) return;
    const next = orderedScholars[(index + delta + orderedScholars.length) % orderedScholars.length];
    if (next) onSelect({ scholarId: next.id, strand });
  };

  const byState = new Map<ExpectationState, ExpectationRow[]>();
  for (const row of data?.expectations ?? []) {
    byState.set(row.state, [...(byState.get(row.state) ?? []), row]);
  }
  const counts = {
    shown: byState.get("shown")?.length ?? 0,
    wrong_idea: byState.get("wrong_idea")?.length ?? 0,
    seen: byState.get("seen")?.length ?? 0,
    not_seen: byState.get("not_seen")?.length ?? 0,
  };
  // An expectation left with only notes a teacher took off stays in view
  // (with "Put back"), not folded away under "Not seen yet".
  const unseen = byState.get("not_seen") ?? [];
  const takenOff = unseen.filter((row) => row.notes.length > 0);
  byState.set("not_seen", unseen.filter((row) => row.notes.length === 0));

  const expectations = data?.expectations ?? [];
  const level = counts.shown > 0 ? halfGradeText(scienceLadderLevel(counts.shown, rowBandTotals(expectations))) : null;
  const gapBand = scholarGapBand(scholar.gradeLevel, expectations);
  const ownBand = scienceBandForGrade(scholar.gradeLevel);
  const seed =
    onAskAide && gapBand
      ? scholarGapsAideSeed({
          scholarName: scholar.name,
          gradeText: ownBand === null ? null : scienceBandLabel(ownBand).toLowerCase(),
          strandLabel: strand === null ? null : scienceStrandLabel(strand).toLowerCase(),
          bandText: bandSpanText([gapBand.band]),
          gaps: gapBand.gaps,
        })
      : null;

  return (
    <Box p={4} data-testid="science-strand-panel">
      <ScholarStepperHeader
        scholar={scholar}
        index={index}
        total={orderedScholars.length}
        subtitle={strand === null ? "Content knowledge and understanding" : scienceStrandLabel(strand)}
        imageSrc={scholar.image}
        onStep={step}
        showName={false}
      />
      <ChakraLink asChild fontFamily="heading" fontSize="sm" color="violet.700" mb={3} display="inline-block">
        <NextLink href={props.profileHref}>Open profile</NextLink>
      </ChakraLink>

      {data === undefined ? (
        <Flex align="center" justify="center" gap={2} py={12}>
          <Spinner size="sm" color="violet.500" />
          <Text fontSize="sm" color="charcoal.400">
            Loading detail…
          </Text>
        </Flex>
      ) : (
        <>
          <Text fontFamily="body" fontSize="sm" color="charcoal.700" mb={1}>
            {level === null ? bandSummary(counts) : `Level ${level} · ${bandSummary(counts)}`}
          </Text>
          {/* The term's pace (the matrix's Pace lens shows the last school
              month), once anything was newly shown this term. */}
          {data.termPace && data.termPace.pace.learned + data.termPace.pace.known > 0 && (
            <Text fontFamily="body" fontSize="sm" color="charcoal.700" mb={1} data-testid="science-term-pace">
              {data.termPace.periodLabel} so far: {paceCellReadout("science", data.termPace.pace, "the term")}.
            </Text>
          )}
          <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={3}>
            Shown in any order; the level is where a scholar following the NGSS order would be after that many.
          </Text>
          {seed !== null && gapBand && (
            <DesignActivityButton
              mb={4}
              onClick={() => onAskAide?.(seed)}
              testId="science-scholar-aide"
              caption={`For the ${gapBand.gaps.length} ${bandSpanText([gapBand.band])} expectations not shown yet.`}
            />
          )}
          {STATE_SECTIONS.map(({ state, heading }) => {
            const rows = byState.get(state) ?? [];
            const takenOffSection = state === "not_seen" && takenOff.length > 0 && (
              <Box mb={2}>
                <Text fontFamily="body" fontSize="xs" fontWeight="600" color="fg.muted" mb={2}>
                  Taken off by a teacher ({takenOff.length})
                </Text>
                {takenOff.map((row) => (
                  <ExpectationBlock
                    key={row.code}
                    row={row}
                    scholar={scholar}
                    inst={props.inst}
                    onSetRejected={props.onSetRejected}
                  />
                ))}
              </Box>
            );
            if (rows.length === 0) return takenOffSection ? <Box key={state}>{takenOffSection}</Box> : null;
            if (state === "not_seen") {
              return (
                <Box key={state}>
                  {takenOffSection}
                  <Button
                    size="sm"
                    variant="ghost"
                    fontFamily="heading"
                    px={0}
                    onClick={() => setShowUnseen((v) => !v)}
                    aria-expanded={showUnseen}
                  >
                    {showUnseen ? "Hide" : "Show"} {heading.toLowerCase()} ({rows.length})
                  </Button>
                  {showUnseen && (
                    <Box mt={2}>
                      {rows.map((row) => (
                        <ExpectationBlock
                          key={row.code}
                          row={row}
                          scholar={scholar}
                          inst={props.inst}
                          onSetRejected={props.onSetRejected}
                        />
                      ))}
                    </Box>
                  )}
                </Box>
              );
            }
            return (
              <Box key={state} mb={2}>
                <Text fontFamily="body" fontSize="xs" fontWeight="600" color="fg.muted" mb={2}>
                  {heading} ({rows.length})
                </Text>
                {rows.map((row) => (
                  <ExpectationBlock
                    key={row.code}
                    row={row}
                    scholar={scholar}
                    inst={props.inst}
                    onSetRejected={props.onSetRejected}
                  />
                ))}
              </Box>
            );
          })}
        </>
      )}
    </Box>
  );
}

/**
 * The panel at lg and up, the end drawer below. Escape closes it (outside a
 * text field).
 */
function PanelShell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const presentation = useBreakpointValue({ base: "drawer", lg: "panel" });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <MasteryDetailFrame title={title} onClose={onClose}>
        {presentation === "drawer" ? null : children}
      </MasteryDetailFrame>
      <Drawer.Root
        open={presentation === "drawer"}
        onOpenChange={(details) => {
          if (!details.open) onClose();
        }}
        placement="end"
        size="sm"
      >
        <Portal>
          <Drawer.Backdrop display={{ base: "block", lg: "none" }} />
          <Drawer.Positioner display={{ base: "flex", lg: "none" }}>
            <Drawer.Content bg="white">
              <Drawer.Header borderBottomWidth="1px" borderColor="gray.100">
                <Drawer.Title color="navy.600">{title}</Drawer.Title>
                <Drawer.CloseTrigger asChild>
                  <Button size="xs" variant="ghost" aria-label="Close detail panel">
                    <X size={15} />
                  </Button>
                </Drawer.CloseTrigger>
              </Drawer.Header>
              <Drawer.Body p={0}>{presentation === "drawer" ? children : null}</Drawer.Body>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>
    </>
  );
}

export function ScienceStrandPanel(props: ScienceStrandPanelProps) {
  const { onSelect } = props;
  const close = useCallback(() => onSelect(null), [onSelect]);
  return (
    <PanelShell title={props.scholar.name} onClose={close}>
      <PanelBody {...props} />
    </PanelShell>
  );
}

export interface ScienceGroupGapsPanelProps {
  strand: ScienceStrand;
  /** The visible columns: the group. */
  scholars: readonly RosterScholar[];
  /** The strand's expectations with how many of the group showed each; undefined while loading. */
  data: ScienceGroupStrandData | undefined;
  onClose: () => void;
  onAskAide?: (seed: string) => void;
}

export function ScienceGroupGapsPanel({ strand, scholars, data, onClose, onAskAide }: ScienceGroupGapsPanelProps) {
  const span = groupBandSpan(scholars.map((s) => s.gradeLevel));
  const spanText = bandSpanText(span);
  const inSpan = (data?.expectations ?? []).filter((e) => span.includes(e.band));
  const gaps = inSpan.filter((e) => e.shownBy === 0);
  const strandLabel = scienceStrandLabel(strand);
  const seed = onAskAide
    ? groupGapsAideSeed({
        scholarNames: scholars.map((s) => s.name),
        strandLabel: strandLabel.toLowerCase(),
        bandsText: spanText,
        gaps,
      })
    : null;

  return (
    <PanelShell title={strandLabel} onClose={onClose}>
      <Box p={4} data-testid="science-group-panel">
        {data === undefined ? (
          <Flex align="center" justify="center" gap={2} py={12}>
            <Spinner size="sm" color="violet.500" />
            <Text fontSize="sm" color="charcoal.400">
              Loading detail…
            </Text>
          </Flex>
        ) : (
          <>
            <Text fontFamily="body" fontSize="sm" color="charcoal.700" mb={1}>
              {gaps.length === 0
                ? `Someone in this group has shown each of the ${inSpan.length} ${spanText} expectations.`
                : `${gaps.length} of the ${inSpan.length} ${spanText} expectations aren't shown by anyone in this group yet.`}
            </Text>
            <Text fontFamily="body" fontSize="xs" color="fg.muted" mb={3}>
              From the {scholars.length} {scholars.length === 1 ? "scholar" : "scholars"} on the page, across their
              grades.
            </Text>
            {seed !== null && (
              <DesignActivityButton mb={4} onClick={() => onAskAide?.(seed)} testId="science-group-aide" />
            )}
            {SCIENCE_BANDS.filter((b) => span.includes(b.key)).map((band) => {
              const rows = gaps.filter((e) => e.band === band.key);
              if (rows.length === 0) return null;
              return (
                <Box key={band.key} mb={3}>
                  <Text fontFamily="body" fontSize="xs" fontWeight="600" color="fg.muted" mb={2}>
                    {band.label} ({rows.length})
                  </Text>
                  {rows.map((row) => (
                    <Box key={row.code} mb={3} data-testid={`science-gap-${row.code}`}>
                      <Text fontFamily="body" fontSize="xs" color="gray.500" fontVariantNumeric="tabular-nums">
                        {row.code}
                      </Text>
                      <Text fontFamily="body" fontSize="sm" color="charcoal.800">
                        {row.description}
                      </Text>
                      {(row.wrongIdeaBy > 0 || row.seenBy > 0) && (
                        <Text fontFamily="body" fontSize="xs" color="fg.muted" mt={0.5}>
                          {[
                            row.wrongIdeaBy > 0 ? `wrong idea from ${row.wrongIdeaBy}` : null,
                            row.seenBy > 0 ? `seen below the bar by ${row.seenBy}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      )}
                    </Box>
                  ))}
                </Box>
              );
            })}
          </>
        )}
      </Box>
    </PanelShell>
  );
}
