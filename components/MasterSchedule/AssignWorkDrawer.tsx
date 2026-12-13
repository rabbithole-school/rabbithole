"use client";

/**
 * AssignWorkDrawer — the ONE "Assign work" verb, one modal, two entry points
 * (review/now-view-redesign.html §6). Rendered as a centered Dialog: the learner
 * flow is a wide two-column layout (who + what kind | details), the group flow a
 * single narrow column. The component keeps its historical name; every host
 * imports it by that name. The surface supplies the default target:
 *
 *   • Schedule (Now / Day / Week) → a GROUP in a block. Writes a class
 *     `schedulePlacements` row via `masterSchedule.placeClass` (a subject and
 *     teacher; work for it is given, never placed). "Group A has Fraction
 *     Sense in Block B."
 *   • Scholars (roster row / multi-select, or an empty target picked here) → a
 *     LEARNER, right now or queued. One "What to assign" selector, three kinds,
 *     all under the one verb:
 *       – Curriculum → assign an EXISTING activity from a unit via
 *         `assignments.assignWork` (live now or planned, one write). This is
 *         the teacher pulling something from the Curriculum library onto one
 *         scholar on the spot — no re-authoring.
 *       – New activity → improvise a one-scholar activity on the spot via
 *         `assignments.dispatchActivity` (free-text prompt, "make one up now").
 *       – Quest → a teacher's offer via `questProposals.offerQuest`
 *         (TRA-696): one thing the scholar makes (an app, a presentation or
 *         a Python program), already approved with the teacher as advisor,
 *         on the scholar's Quests tab as "Picked for you".
 *     Naming the three kinds explicitly (rather than a blurry "Activity")
 *     stops "assign existing" and "invent new" from hiding behind one word.
 *
 * When the surface supplies no scholar (e.g. the Schedule > Now "Assign to a
 * scholar" button), the modal shows an inline ScholarPicker in the left column
 * so the teacher can choose the child right here.
 *
 * Both flows converge on the same confirmation shape — target · work · timing ·
 * mode — so Assign and "Dispatch" are one concept, not competing products. The
 * bot (give / place_class tools) is the text/voice twin of this
 * GUI and remains the accessibility path; it has its own door (the aide dock),
 * so this modal no longer carries an "Ask the bot instead" button.
 */
import { useMemo, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  Flex,
  HStack,
  Input,
  Portal,
  SimpleGrid,
  Text,
  Textarea,
  VStack,
  chakra,
} from "@chakra-ui/react";
import { CaretLeft, CaretRight, X } from "@phosphor-icons/react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  GiveWindowFields,
  giveButtonLabel,
  showsUpAt,
  useGiveChoices,
  useMinuteNow,
  type GiveFinish,
  type ShowsUp,
} from "@/components/GiveWindowFields";
import type { Id } from "@/convex/_generated/dataModel";
import { toaster } from "@/lib/toaster";
import { serverErrorMessage } from "@/lib/serverErrorMessage";
import { ScholarPicker } from "@/components/ScholarPicker";
import { QuestKindPicker } from "@/components/QuestKindPicker";
import type { QuestKind } from "@/shared/questRows";
import { StyledDialogContent } from "@/components/ui/StyledDialogContent";
import { useScholarRoster } from "@/hooks/useScholarRoster";

export type AssignMode = "classFocus" | "homework";

/** Three ways to hand a learner work — all under the one "Assign work" verb.
 *  Curriculum → assign an existing activity from a unit; New activity → an
 *  ad-hoc dispatch improvised on the spot; Quest → offer one thing for them
 *  to make. Named explicitly so "assign existing" and "invent new" don't blur. */
export type WorkKind = "curriculum" | "adhoc" | "quest";

/** The default target — supplied by whichever surface opened the drawer. */
export type AssignTarget =
  | {
      kind: "group";
      periodId: Id<"reportingPeriods">;
      groupId: Id<"scholarGroups">;
      groupLabel: string;
      /** When present, the class lands in this block/day; otherwise it has no day yet. */
      blockId?: Id<"scheduleBlocks">;
      weekday?: number;
      slotLabel?: string;
      defaultTeacherId?: Id<"users">;
    }
  | {
      kind: "learner";
      /** Zero, one, or many scholars. Empty → the drawer shows a picker so the
       *  teacher can choose the child here (e.g. the Now-view entry point). */
      scholars: { id: Id<"users">; name: string }[];
      /** Framing preset — advances / supports / enriches; all one verb. */
      intent?: LearnerIntent;
      /** Open straight into a given kind. Defaults to Curriculum. */
      defaultKind?: WorkKind;
    };

export type LearnerIntent = "next" | "scaffold" | "extension" | "custom";

const INTENT_COPY: Record<
  LearnerIntent,
  { heading: string; hint: string; placeholder: string }
> = {
  next: {
    heading: "Assign the next step",
    hint: "Advance an on-track scholar to what comes next.",
    placeholder: "e.g. Extend the number-line model to negative values",
  },
  scaffold: {
    heading: "Offer a supporting step",
    hint: "A gentler way in for a scholar who's stuck — not a deficit label.",
    placeholder: "e.g. Try the same idea with a concrete fraction model",
  },
  extension: {
    heading: "Hand off an extension",
    hint: "Enrichment for a scholar who finished the core prompt.",
    placeholder: "e.g. Explore how this applies to musical rhythm",
  },
  custom: {
    heading: "Assign work",
    hint: "Give this scholar something to explore, right now or queued.",
    placeholder: "e.g. Explore taxation methods in Copenhagen",
  },
};

export function AssignWorkDrawer({
  open,
  onClose,
  target,
}: {
  open: boolean;
  onClose: () => void;
  target: AssignTarget | null;
}) {
  // The learner flow carries a scholar picker + kind switch + details, so it
  // gets a wide two-column modal; the group flow is a title + mode and stays
  // a single narrow column.
  const wide = target?.kind === "learner";
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(d) => {
        if (!d.open) onClose();
      }}
      placement="center"
      size={wide ? "xl" : "md"}
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <StyledDialogContent
            maxW={wide ? "6xl" : "lg"}
            display="flex"
            flexDirection="column"
            bg="white"
            shadow="lg"
            h={wide ? "min(800px, calc(100dvh - 3rem))" : undefined}
            maxH="calc(100dvh - 3rem)"
          >
            {target && (
              <AssignWorkForm key={targetKey(target)} target={target} onClose={onClose} />
            )}
          </StyledDialogContent>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function targetKey(t: AssignTarget): string {
  return t.kind === "group"
    ? `group:${t.groupId}:${t.blockId ?? "-"}:${t.weekday ?? "-"}`
    : `learner:${t.scholars.map((s) => s.id).join(",")}:${t.intent ?? "custom"}`;
}

function AssignWorkForm({
  target,
  onClose,
}: {
  target: AssignTarget;
  onClose: () => void;
}) {
  const placeClass = useMutation(api.masterSchedule.placeClass);
  const dispatchActivity = useMutation(api.assignments.dispatchActivity);
  const offerQuest = useMutation(api.questProposals.offerQuest);
  const assignWork = useMutation(api.assignments.assignWork);
  const { scholars: roster } = useScholarRoster();

  const intent: LearnerIntent = target.kind === "learner" ? target.intent ?? "custom" : "custom";
  const copy = INTENT_COPY[intent];

  const [title, setTitle] = useState("");
  const [guidance, setGuidance] = useState("");
  // A Quest offer's kind and one-line mission (its name is `title`).
  const [questKind, setQuestKind] = useState<QuestKind>("app");
  const [mission, setMission] = useState("");
  // Giving work asks when it shows up and when it's finished (TRA-571).
  const nowMs = useMinuteNow();
  const [showsUp, setShowsUp] = useState<ShowsUp>({ kind: "now" });
  const [finish, setFinish] = useState<GiveFinish | null>(null);
  const timing: "now" | "later" = showsUp.kind === "now" ? "now" : "later";
  const [kind, setKind] = useState<WorkKind>(
    target.kind === "learner" ? target.defaultKind ?? "curriculum" : "curriculum",
  );
  // The existing curriculum activity chosen for the "Curriculum" kind.
  const [curSel, setCurSel] = useState<{
    unitId: Id<"units">;
    unitTitle: string;
    activityId: Id<"activities">;
    activityTitle: string;
  } | null>(null);
  // Set when the teacher chooses a scholar in-drawer (empty learner target).
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The scholars this assignment lands on: the ones the surface supplied, or the
  // single one picked here. Names resolve from the roster for toasts/dispatch.
  const scholars = useMemo<{ id: Id<"users">; name: string }[]>(() => {
    if (target.kind !== "learner") return [];
    if (target.scholars.length > 0) return target.scholars;
    if (!pickedId) return [];
    const found = roster.find((s) => s.id === pickedId);
    return [{ id: pickedId as Id<"users">, name: found?.name ?? "Scholar" }];
  }, [target, pickedId, roster]);

  // The learner target arrived without a scholar → let the teacher pick one.
  const needsScholarPick = target.kind === "learner" && target.scholars.length === 0;
  const isLearner = target.kind === "learner";
  const isCurriculum = isLearner && kind === "curriculum";
  const isQuest = isLearner && kind === "quest";

  const titleLabel =
    target.kind === "group"
      ? "Subject / class name"
      : isQuest
        ? "Name"
        : "What should they explore?";
  const titlePlaceholder =
    target.kind === "group"
      ? "e.g. Fraction Sense"
      : isQuest
        ? "e.g. Tide Pool Guide"
        : copy.placeholder;

  const contextLine = useMemo(() => {
    if (target.kind === "group") {
      return target.slotLabel
        ? `${target.groupLabel} · ${target.slotLabel}`
        : `${target.groupLabel} · no day yet`;
    }
    if (scholars.length === 0) return "Choose a scholar";
    return scholars.length === 1 ? scholars[0].name : `${scholars.length} scholars`;
  }, [target, scholars]);

  const giveChoices = useGiveChoices(
    isLearner && !isQuest && scholars.length > 0
      ? {
          scholarIds: scholars.map((s) => s.id),
          ...(isCurriculum && curSel
            ? { unitId: curSel.unitId, activityId: curSel.activityId }
            : {}),
          startsAt: showsUpAt(showsUp, nowMs),
        }
      : "skip",
    nowMs,
  );

  const canSubmit =
    !saving &&
    (target.kind === "group"
      ? title.trim().length > 0
      : scholars.length > 0 &&
        (isQuest || finish !== null) &&
        (isCurriculum ? curSel !== null : title.trim().length > 0) &&
        (!isQuest || mission.trim().length > 0));

  async function submit() {
    if (!canSubmit) return;
    setSaving(true);
    try {
      if (target.kind === "group") {
        await placeClass({
          periodId: target.periodId,
          groupId: target.groupId,
          subject: title.trim(),
          ...(target.defaultTeacherId ? { teacherId: target.defaultTeacherId } : {}),
          ...(target.weekday != null ? { weekday: target.weekday } : {}),
          ...(target.blockId ? { blockId: target.blockId } : {}),
        });
        toaster.create({
          title: "Added to the schedule",
          description: `${title.trim()} · ${target.groupLabel}`,
          type: "success",
        });
      } else if (isCurriculum && curSel) {
        // Assign an EXISTING curriculum activity to each scholar. assignWork
        // find-or-creates the assignment and gives the activity: live now for
        // "Now", planned for a later time (one write, TRA-571).
        if (!finish) return;
        const startsAt = showsUpAt(showsUp, Date.now());
        for (const s of scholars) {
          await assignWork({
            unitId: curSel.unitId,
            scholarIds: [s.id],
            startsAt,
            target: { kind: "activity", activityId: curSel.activityId },
            finish,
          });
        }
        toaster.create({
          title: timing === "now" ? "Given now" : "Planned",
          description: `${curSel.activityTitle} · ${contextLine}`,
          type: "success",
        });
      } else if (isQuest) {
        // Offer a Quest: one thing each scholar makes, already approved, with
        // this teacher as advisor. Each scholar gets their own Quest.
        for (const s of scholars) {
          await offerQuest({
            scholarId: s.id,
            kind: questKind,
            title: title.trim(),
            mission: mission.trim(),
          });
        }
        toaster.create({
          title: "Quest offered",
          description: `${title.trim()} · ${contextLine}. It's on their Quests tab, picked for them by you.`,
          type: "success",
        });
      } else {
        // Ad-hoc dispatch — improvise a new one-scholar activity on the spot.
        if (!finish) return;
        for (const s of scholars) {
          await dispatchActivity({
            scholarId: s.id,
            title: title.trim(),
            ...(guidance.trim() ? { systemPrompt: guidance.trim() } : {}),
            finish,
            live: timing === "now",
            ...(showsUp.kind === "at" ? { startsAt: showsUp.at } : {}),
          });
        }
        toaster.create({
          title: timing === "now" ? "Dispatched now" : "Planned",
          description: `${title.trim()} · ${contextLine}`,
          type: "success",
        });
      }
      onClose();
    } catch (err) {
      toaster.create({ title: "Couldn't assign", description: serverErrorMessage(err, "Check your connection and try again."), type: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {/* Header */}
      <Flex
        align="center"
        justify="space-between"
        px={isLearner ? 6 : 5}
        py={4}
        borderBottom="1px solid"
        borderColor="gray.100"
      >
        <Box>
          <Text fontFamily="heading" fontWeight="700" fontSize="md" color="navy.700">
            {target.kind === "group"
              ? "Assign work"
              : isQuest
                ? "Offer a Quest"
                : isCurriculum
                  ? "Assign an activity"
                  : copy.heading}
          </Text>
          <Text fontSize="xs" color="charcoal.400" lineClamp={1}>
            {contextLine}
          </Text>
        </Box>
        <chakra.button
          type="button"
          cursor="pointer"
          onClick={onClose}
          aria-label="Close"
          color="charcoal.400"
          _hover={{ color: "charcoal.600" }}
          p={1}
        >
          <X size={18} />
        </chakra.button>
      </Flex>

      {/* Body — learner flow: two columns (who | what + details); group flow:
          one column. The body itself never scrolls: the scholar list fills the
          left column and scrolls inside itself; the right column scrolls only
          if the viewport is shorter than its content. */}
      <SimpleGrid
        columns={isLearner ? { base: 1, md: 2 } : 1}
        gap={isLearner ? 8 : 5}
        px={isLearner ? 6 : 5}
        py={5}
        flex={1}
        minH={0}
        overflow="hidden"
        alignItems="stretch"
      >
        {isLearner && (
          <Flex direction="column" minH={0}>
            {needsScholarPick ? (
              <Field label="Scholar" fill>
                <Flex
                  direction="column"
                  flex={1}
                  minH={0}
                  borderWidth="1px"
                  borderColor="gray.100"
                  borderRadius="lg"
                  p={1}
                >
                  <ScholarPicker
                    mode="single"
                    selected={pickedId}
                    onChange={setPickedId}
                    searchable
                    autoFocusSearch
                    showGroups
                    fill
                  />
                </Flex>
              </Field>
            ) : (
              <Field label={scholars.length === 1 ? "Scholar" : "Scholars"}>
                <Box
                  borderWidth="1px"
                  borderColor="gray.100"
                  borderRadius="lg"
                  px={3}
                  py={2.5}
                >
                  <Text fontSize="sm" color="navy.700" fontWeight="600">
                    {scholars.map((s) => s.name).join(", ")}
                  </Text>
                </Box>
              </Field>
            )}
          </Flex>
        )}

        <Flex direction="column" gap={5} minH={0} overflowY="auto">
        {isLearner && (
          <Field label="What to assign">
            <Segmented
              fitted
              options={[
                { value: "curriculum", label: "Curriculum" },
                { value: "adhoc", label: "New activity" },
                { value: "quest", label: "Quest" },
              ]}
              value={kind}
              onChange={(v) => {
                setKind(v as WorkKind);
                setCurSel(null);
              }}
            />
            <Text fontSize="2xs" color="charcoal.300" mt={1.5}>
              {isCurriculum
                ? "Pull an existing activity from the Curriculum library onto this scholar."
                : isQuest
                  ? "One thing they make, already approved, with you as advisor. It goes on their Quests tab as picked for them by you."
                  : "Improvise a brand-new one-scholar activity on the spot."}
            </Text>
          </Field>
        )}

        {isCurriculum && (
          <Field label="Activity" fill={!curSel}>
            {curSel ? (
              <Flex
                align="center"
                justify="space-between"
                gap={2}
                borderWidth="1px"
                borderColor="violet.200"
                bg="violet.50"
                borderRadius="lg"
                px={3}
                py={2.5}
              >
                <Box minW={0}>
                  <Text fontSize="sm" color="navy.700" fontWeight="600" lineClamp={1}>
                    {curSel.activityTitle}
                  </Text>
                  <Text fontSize="2xs" color="charcoal.400" lineClamp={1}>
                    {curSel.unitTitle}
                  </Text>
                </Box>
                <chakra.button
                  type="button"
                  cursor="pointer"
                  onClick={() => setCurSel(null)}
                  color="violet.600"
                  fontSize="xs"
                  fontWeight="600"
                  flexShrink={0}
                >
                  Change
                </chakra.button>
              </Flex>
            ) : (
              <CurriculumActivityPicker onPick={setCurSel} autoFocus={!needsScholarPick} fill />
            )}
          </Field>
        )}

        {isQuest && (
          <Field label="It will be">
            <QuestKindPicker
              value={questKind}
              onChange={setQuestKind}
              ariaLabel="It will be"
              disabled={saving}
            />
          </Field>
        )}

        {!isCurriculum && (
          <Field label={titleLabel}>
            <Input
              autoFocus={!needsScholarPick && !isCurriculum}
              placeholder={titlePlaceholder}
              value={title}
              // A Quest's name is capped by questProposals.offerQuest.
              maxLength={isQuest ? QUEST_TITLE_MAX : undefined}
              onChange={(e) =>
                setTitle(
                  isQuest
                    ? e.target.value.slice(0, QUEST_TITLE_MAX)
                    : e.target.value,
                )
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && target.kind === "group") {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
          </Field>
        )}

        {isQuest && (
          <Field label="Mission">
            <Input
              aria-label="Mission"
              placeholder="What they'll make, and who it's for"
              value={mission}
              maxLength={QUEST_MISSION_MAX}
              onChange={(e) => setMission(e.target.value.slice(0, QUEST_MISSION_MAX))}
            />
          </Field>
        )}

        {target.kind === "learner" && !isCurriculum && !isQuest && (
          <Field label="Guidance for the tutor (optional)">
            <Textarea
              placeholder="How should the AI tutor approach this? Left blank, it stays Socratic."
              value={guidance}
              onChange={(e) => setGuidance(e.target.value)}
              rows={3}
            />
          </Field>
        )}

        {isLearner && !isQuest && (
          <GiveWindowFields
            choices={giveChoices}
            nowMs={nowMs}
            showsUp={showsUp}
            onShowsUpChange={setShowsUp}
            finish={finish}
            onFinishChange={setFinish}
            allowEndOfUnit={isCurriculum}
          />
        )}

        {target.kind === "group" && !target.slotLabel && (
          <Text fontSize="2xs" color="charcoal.300">
            No block selected: this class has no day yet. Give it a day on School ›
            Classes & times.
          </Text>
        )}
        </Flex>
      </SimpleGrid>

      {/* Footer */}
      <Flex
        align="center"
        justify="flex-end"
        gap={2}
        px={isLearner ? 6 : 5}
        py={4}
        borderTop="1px solid"
        borderColor="gray.100"
      >
        <Button
          colorPalette="violet"
          onClick={() => void submit()}
          disabled={!canSubmit}
          loading={saving}
        >
          {target.kind === "group"
            ? "Add to schedule"
            : isQuest
              ? "Offer Quest"
              : giveButtonLabel(
                  finish,
                  timing === "now"
                    ? isCurriculum
                      ? "Give now"
                      : "Dispatch now"
                    : "Plan it",
                )}
        </Button>
      </Flex>
    </>
  );
}

/** The limits `questProposals.offerQuest` enforces (QUEST_PROPOSAL_TITLE_MAX,
 *  units.QUEST_MISSION_LIMITS), as the Quests board's dialog reads them. */
const QUEST_TITLE_MAX = 80;
const QUEST_MISSION_MAX = 140;

// ── Small local form primitives ──────────────────────────────────────────────

function Field({
  label,
  children,
  fill = false,
}: {
  label: string;
  children: React.ReactNode;
  /** Stretch to the parent's height as a flex column (for a scrolling child). */
  fill?: boolean;
}) {
  return (
    <Box
      display={fill ? "flex" : undefined}
      flexDirection={fill ? "column" : undefined}
      flex={fill ? 1 : undefined}
      minH={fill ? 0 : undefined}
    >
      <Text
        fontSize="xs"
        color="charcoal.400"
        fontFamily="heading"
        fontWeight="600"
        textTransform="uppercase"
        letterSpacing="0.04em"
        mb={1.5}
      >
        {label}
      </Text>
      {children}
    </Box>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  fitted = false,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  /** Stretch to fill the row with equal-width buttons (for 3+ options). */
  fitted?: boolean;
}) {
  return (
    <HStack
      gap={1}
      p={1}
      bg="gray.100"
      borderRadius="lg"
      display={fitted ? "flex" : "inline-flex"}
      w={fitted ? "full" : undefined}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <chakra.button
            key={o.value}
            type="button"
            cursor="pointer"
            onClick={() => onChange(o.value)}
            flex={fitted ? 1 : undefined}
            px={fitted ? 2 : 3}
            py={1.5}
            borderRadius="md"
            fontFamily="heading"
            fontWeight="600"
            fontSize={fitted ? "xs" : "sm"}
            whiteSpace="nowrap"
            bg={active ? "white" : "transparent"}
            color={active ? "navy.700" : "charcoal.400"}
            shadow={active ? "xs" : "none"}
            _hover={active ? {} : { color: "charcoal.600" }}
            transition="background 0.1s, color 0.1s"
          >
            {o.label}
          </chakra.button>
        );
      })}
    </HStack>
  );
}

/**
 * CurriculumActivityPicker — a compact, in-modal Unit → Activity drill-down
 * for the "Curriculum" kind. Lists real curriculum units (scholar-owned IS /
 * quest units are filtered out), then the activities inside the chosen unit
 * (flattened across its lessons via `activities.listByUnitPublic`). The lesson
 * level is skipped: `assignWork`'s activity target only needs unitId +
 * activityId, and a form column is too narrow for the 3-column dialog picker.
 */
function CurriculumActivityPicker({
  onPick,
  autoFocus = true,
  fill = false,
}: {
  /** False when another field (the scholar search) should own initial focus. */
  autoFocus?: boolean;
  /** Fill the parent flex column instead of capping the list at 220px. */
  fill?: boolean;
  onPick: (sel: {
    unitId: Id<"units">;
    unitTitle: string;
    activityId: Id<"activities">;
    activityTitle: string;
  }) => void;
}) {
  const units = useQuery(api.units.list, {});
  const [unitId, setUnitId] = useState<Id<"units"> | null>(null);
  const [unitTitle, setUnitTitle] = useState("");
  const [query, setQuery] = useState("");
  const activities = useQuery(
    api.activities.listByUnitPublic,
    unitId ? { unitId } : "skip",
  );

  // Real curriculum only — scholar-authored IS/quest units are private and
  // shouldn't show up as "assign an existing activity" sources.
  const curriculumUnits = useMemo(
    () =>
      (units ?? []).filter((u) => u.isActive !== false && !u.authorScholarId),
    [units],
  );

  const needle = query.trim().toLowerCase();
  const unitMatches = useMemo(
    () =>
      needle
        ? curriculumUnits.filter((u) =>
            (u.title ?? "").toLowerCase().includes(needle),
          )
        : curriculumUnits,
    [curriculumUnits, needle],
  );
  const activityMatches = useMemo(
    () =>
      needle
        ? (activities ?? []).filter((a) =>
            (a.title ?? "").toLowerCase().includes(needle),
          )
        : activities ?? [],
    [activities, needle],
  );

  // Unit chosen → show its activities.
  if (unitId) {
    return (
      <Flex
        direction="column"
        flex={1}
        minH={0}
        borderWidth="1px"
        borderColor="gray.100"
        borderRadius="lg"
      >
        <Flex
          align="center"
          gap={2}
          px={3}
          py={2}
          borderBottom="1px solid"
          borderColor="gray.50"
        >
          <chakra.button
            type="button"
            cursor="pointer"
            onClick={() => {
              setUnitId(null);
              setUnitTitle("");
              setQuery("");
            }}
            color="violet.600"
            fontSize="xs"
            fontWeight="600"
            display="inline-flex"
            alignItems="center"
            gap={1}
            flexShrink={0}
          >
            <CaretLeft size={12} /> Units
          </chakra.button>
          <Text fontSize="xs" color="charcoal.400" lineClamp={1}>
            {unitTitle}
          </Text>
        </Flex>
        <Flex direction="column" flex={1} minH={0} p={2}>
          <Input
            size="sm"
            placeholder="Search activities…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            mb={2}
            autoFocus
          />
          <VStack
            align="stretch"
            gap={0.5}
            flex={1}
            minH={fill ? "160px" : 0}
            maxH={fill ? undefined : "220px"}
            overflowY="auto"
            role="listbox"
            aria-label="Curriculum activities"
          >
            {activities === undefined && (
              <Text fontSize="xs" color="charcoal.300" px={2} py={3}>
                Loading…
              </Text>
            )}
            {activities && activityMatches.length === 0 && (
              <Text fontSize="xs" color="charcoal.300" px={2} py={3}>
                No activities in this unit.
              </Text>
            )}
            {activityMatches.map((a) => (
              <chakra.button
                key={a._id}
                type="button"
                role="option"
                cursor="pointer"
                onClick={() =>
                  onPick({
                    unitId,
                    unitTitle,
                    activityId: a._id,
                    activityTitle: a.title,
                  })
                }
                textAlign="left"
                px={3}
                py={2}
                borderRadius="md"
                _hover={{ bg: "violet.50" }}
              >
                <Text
                  fontSize="sm"
                  color="navy.700"
                  fontWeight="600"
                  lineClamp={1}
                >
                  {a.title}
                </Text>
                <Text
                  fontSize="2xs"
                  color="charcoal.300"
                  textTransform="capitalize"
                >
                  {a.kind}
                  {a.durationMinutes ? ` · ${a.durationMinutes} min` : ""}
                </Text>
              </chakra.button>
            ))}
          </VStack>
        </Flex>
      </Flex>
    );
  }

  // No unit chosen yet → show the unit list.
  return (
    <Flex
      direction="column"
      flex={1}
      minH={0}
      borderWidth="1px"
      borderColor="gray.100"
      borderRadius="lg"
      p={2}
    >
      <Input
        size="sm"
        placeholder="Search units…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        mb={2}
        autoFocus={autoFocus}
      />
      <VStack
        align="stretch"
        gap={0.5}
        flex={1}
        minH={fill ? "160px" : 0}
        maxH={fill ? undefined : "220px"}
        overflowY="auto"
        role="listbox"
        aria-label="Curriculum units"
      >
        {units === undefined && (
          <Text fontSize="xs" color="charcoal.300" px={2} py={3}>
            Loading…
          </Text>
        )}
        {units && unitMatches.length === 0 && (
          <Text fontSize="xs" color="charcoal.300" px={2} py={3}>
            No units found.
          </Text>
        )}
        {unitMatches.map((u) => (
          <chakra.button
            key={u._id}
            type="button"
            role="option"
            cursor="pointer"
            onClick={() => {
              setUnitId(u._id);
              setUnitTitle(u.title);
              setQuery("");
            }}
            textAlign="left"
            px={3}
            py={2}
            borderRadius="md"
            _hover={{ bg: "violet.50" }}
            display="flex"
            alignItems="center"
            justifyContent="space-between"
            gap={2}
          >
            <Text
              fontSize="sm"
              color="navy.700"
              fontWeight="600"
              lineClamp={1}
            >
              {u.emoji ? `${u.emoji} ` : ""}
              {u.title}
            </Text>
            <Box as="span" color="charcoal.300" flexShrink={0}>
              <CaretRight size={12} />
            </Box>
          </chakra.button>
        ))}
      </VStack>
    </Flex>
  );
}
