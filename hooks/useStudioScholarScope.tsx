"use client";

/**
 * useStudioScholarScope — who a class matrix is looking at. The roster, the
 * enrolled-only participation filter, deep-link widening, the scope
 * reconcile, the scoped column pool, and the ScholarScopePicker button, owned
 * once and shared by the Math Skills studio (MathSkillsStudioShell) and the
 * Reading & writing matrix, so both pages show the same scholars for the same
 * scope (T1, T8).
 *
 * Scope (`scopeKey`: "" = all, "mine", or a group id) and the focused scholar
 * (a username slug) are the caller's URL state; participation is component
 * state here.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { ScholarScopePicker } from "@/components/ScholarScopePicker";
import {
  useScholarRoster,
  type RosterGroup,
  type RosterScholar,
} from "@/hooks/useScholarRoster";
import {
  DEFAULT_SCHOLAR_PARTICIPATION,
  scholarMatchesParticipation,
  type ScholarParticipationSelection,
} from "@/shared/scholarParticipation";
import { groupMatchesParticipation } from "@/shared/scholarGroupRouting";
import {
  decideDeepLinkParticipation,
  resolvedEnrollmentStanding,
  useDeepLinkParticipation,
} from "@/hooks/useDeepLinkParticipation";

export type StudioScopeContext = {
  scholars: RosterScholar[];
  groups: RosterGroup[];
  myScholarIds: Set<string>;
  rosterLoading: boolean;
  scopedScholars: RosterScholar[];
  effectiveScholar: RosterScholar | undefined;
  effectiveScholarId: string;
  scopeLabel: string;
  /** The selected group's id (scopeKey when it is a group), else null. Lets the
   *  Mastery body scope the node-anchored checkpoint flags to a settable unit. */
  scopeGroupId: string | null;
  /** The selected group's durable server name, else null when scope is not a
   *  real group. This is resolved with the group row, not a checkpoint query. */
  scopeGroupName: string | null;
  /**
   * Deprecated seam: the scope control now lives as a single button in the
   * shell header band, not in the Mastery body's control row. This is always
   * `null` — kept only so the existing prop plumbing into the Mastery body
   * stays intact while that body drops its former in-body scope-control slot.
   */
  scopeControls: ReactNode;
};

export function useStudioScholarScope({
  scopeKey,
  onSelectScope,
  scholar,
  onSelectScholar,
  showScopeButton,
}: {
  scopeKey: string;
  /** `replace: true` marks an automatic correction — no history entry. */
  onSelectScope: (scopeKey: string, opts?: { replace?: boolean }) => void;
  scholar: string;
  onSelectScholar: (scholar: string) => void;
  /** False hides the picker (a cohort-agnostic lens). */
  showScopeButton: boolean;
}): { ctx: StudioScopeContext; scopeButton: ReactNode } {
  const [participation, setParticipation] =
    useState<ScholarParticipationSelection>(DEFAULT_SCHOLAR_PARTICIPATION);
  const {
    scholars: rosterScholars,
    groups,
    myScholarIds,
    isLoading: rosterLoading,
    isWidening: rosterWidening,
  } = useScholarRoster({
    includeProgramGuests: participation.extendedEducation,
  });

  // A visitor sits in a regular class for their visit day but isn't one of
  // the scholars this studio plans for, so the class matrix leaves them out.
  // Naming one in `?scholar=` opts them in (the participation rule's "naming
  // is opting in"), so a link to a visitor opens that child rather than
  // silently widening to the whole class.
  const scholars = useMemo(
    () =>
      rosterScholars.filter(
        (candidate) =>
          (candidate.enrollmentStanding !== "visitor" ||
            (candidate.username ?? candidate.id) === scholar) &&
          scholarMatchesParticipation(candidate, participation),
      ),
    [participation, rosterScholars, scholar],
  );

  const scopeGroup = groups.find((group) => group.id === scopeKey);
  const hasMine = scholars.some((candidate) => myScholarIds.has(candidate.id));

  // Resolve `?scholar=` (a username) to its enrollment standing with the same
  // indexed, institution-scoped query the Scholars tab uses. It deliberately
  // does NOT read the roster: the roster is enrolled-only until the widen
  // below lands, so a program guest is exactly the scholar it cannot see.
  const scholarSlugResolution = useQuery(
    api.scholars.resolveSlug,
    scholar ? { slug: scholar } : "skip",
  );
  const widenParticipation = useCallback(
    () =>
      setParticipation((prev) =>
        prev.extendedEducation ? prev : { ...prev, extendedEducation: true },
      ),
    [],
  );
  // A shared link that names program guests — `?scope=` on a guest-inclusive
  // group (Robotics, Photography) or `?scholar=` on an Extended-Education
  // scholar — arrives against the enrolled-only default, which hides the very
  // people it named. Widen once, from the URL, exactly as the Scholars tab
  // does; a later manual toggle still wins for the session.
  const deepLinkInputs = {
    scholarSlugPresent: !!scholar,
    // `null` (resolved miss) must stay distinct from `undefined` (in flight),
    // or a stale scholar slug reads as "still loading" and blocks the widen
    // its `?scope=` had already earned.
    scholarEnrollmentStanding: resolvedEnrollmentStanding(scholarSlugResolution),
    groupId: scopeKey || null,
    groups,
    rosterLoading,
  };
  useDeepLinkParticipation({ ...deepLinkInputs, apply: widenParticipation });
  // Is the URL still asking for a widen that has not been applied? Derived
  // from the SAME pure decision the hook drives, so the two cannot disagree —
  // and derived in render rather than latched in state, because a latch would
  // mean calling setState from an effect.
  //
  // It clears itself without a latch: once the widen lands
  // `extendedEducation` is true, and if the teacher later switches the filter
  // back off, `onParticipationChange` pre-clears the guest-dependent scope and
  // scholar first, which drops this decision to "settle" on its own.
  const pendingDeepLinkWiden =
    decideDeepLinkParticipation({ ...deepLinkInputs, enabled: true }) ===
      "widen" && !participation.extendedEducation;

  // Scope is URL state but participation is component state, so a reload or
  // deep link can restore a scope the current filter hides (blank matrix, no
  // pill lit). Reconcile once the roster settles, with the same predicates
  // onParticipationChange applies at switch time. An automatic correction is
  // not an undoable navigation step, so it clears with { replace: true }.
  // Two windows where the roster is not yet the one this effect judges
  // against, and clearing in either loses a scope that was always legal:
  //
  //  - `pendingDeepLinkWiden` — the deep-link widen above and this effect fire
  //    in the SAME commit once the roster settles, and `setParticipation` is
  //    not visible until the next render. Without this gate a guest-inclusive
  //    `?scope=` gets cleared one commit before the widen makes it legal.
  //  - `rosterWidening` — after the widen, `rosterLoading` stays false (the
  //    roster hook keeps the enrolled fallback on purpose) while the rows are
  //    still enrolled-only, so an all-program-guest group reads as a group
  //    with no visible members. Interactive switching dodges this because
  //    onParticipationChange pre-clears anything guest-dependent, leaving
  //    scopeKey === ""; a deep link has nothing to pre-clear.
  useEffect(() => {
    if (rosterLoading || scopeKey === "") return;
    if (pendingDeepLinkWiden || rosterWidening) return;
    if (scopeKey === "mine") {
      if (!hasMine) onSelectScope("", { replace: true });
      return;
    }
    if (
      !scopeGroup ||
      !groupMatchesParticipation(scopeGroup, participation.extendedEducation) ||
      !scopeGroup.scholarIds.some((id) =>
        scholars.some((candidate) => candidate.id === id),
      )
    ) {
      onSelectScope("", { replace: true });
    }
  }, [
    pendingDeepLinkWiden,
    hasMine,
    onSelectScope,
    participation.extendedEducation,
    rosterLoading,
    rosterWidening,
    scholars,
    scopeGroup,
    scopeKey,
  ]);

  const scopedScholars = useMemo(() => {
    const filtered =
      scopeKey === "mine"
        ? scholars.filter((candidate) => myScholarIds.has(candidate.id))
        : scopeGroup
          ? scholars.filter((candidate) =>
              scopeGroup.scholarIds.includes(candidate.id),
            )
          : scholars;
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
  }, [myScholarIds, scholars, scopeGroup, scopeKey]);

  const effectiveScholar = scopedScholars.find(
    (candidate) => (candidate.username ?? candidate.id) === scholar,
  );
  const effectiveScholarId = effectiveScholar?.id ?? "";

  const scopeLabel =
    scopeKey === "mine"
      ? "My scholars"
      : (scopeGroup?.name ?? "All groups");
  // The consolidated "who am I looking at" control — ONE button in the studio
  // header band (below), beside the domain title: the shared ScholarScopePicker,
  // the compact form of the same scope rows the Scholars rail renders. It scopes
  // to a group (the matrix's column pool) OR drills into a single scholar, all
  // from one popover. Only the Mastery lens is scholar-scoped; Content and
  // Manipulatives are cohort-agnostic, so they expose no scope control. The
  // former in-body `scopeControls` slot is gone — Mastery no longer renders a
  // second control row (Lane C), so we pass `null` through the existing plumbing.
  const scopeButton: ReactNode = showScopeButton ? (
    <ScholarScopePicker
      groups={groups}
      scopeKey={scopeKey}
      hasMine={hasMine}
      onSelectScope={(key) => {
        onSelectScope(key);
        if (!effectiveScholar) return;
        const nextGroup = groups.find((group) => group.id === key);
        const remainsVisible =
          key === ""
            ? true
            : key === "mine"
              ? myScholarIds.has(effectiveScholar.id)
              : nextGroup?.scholarIds.includes(effectiveScholar.id) === true;
        if (!remainsVisible) onSelectScholar("");
      }}
      visibleScholarIds={scholars.map((candidate) => candidate.id)}
      scopedScholarIds={scopedScholars.map((s) => s.id)}
      focusScholar={effectiveScholar}
      // The picker deals in scholar ids; this surface's URL slug is the
      // username, so the mapping stays here with the roster that owns it.
      onFocusScholar={(scholarId) => {
        if (!scholarId) {
          onSelectScholar("");
          return;
        }
        const picked = rosterScholars.find((s) => s.id === scholarId);
        onSelectScholar(picked?.username ?? scholarId);
      }}
      participation={participation}
      onParticipationChange={(next) => {
        const nextVisibleScholarIds = new Set(
          rosterScholars
            .filter((candidate) =>
              scholarMatchesParticipation(candidate, next),
            )
            .map((candidate) => candidate.id),
        );
        if (
          scopeGroup &&
          (!groupMatchesParticipation(
            scopeGroup,
            next.extendedEducation,
          ) ||
            !scopeGroup.scholarIds.some((id) =>
              nextVisibleScholarIds.has(id),
            ))
        ) {
          onSelectScope("");
        }
        if (
          scopeKey === "mine" &&
          ![...myScholarIds].some((id) => nextVisibleScholarIds.has(id))
        ) {
          onSelectScope("");
        }
        if (
          effectiveScholar &&
          !scholarMatchesParticipation(effectiveScholar, next)
        ) {
          onSelectScholar("");
        }
        setParticipation(next);
      }}
    />
  ) : null;

  const ctx: StudioScopeContext = {
    scholars,
    groups,
    myScholarIds,
    rosterLoading,
    scopedScholars,
    effectiveScholar,
    effectiveScholarId,
    scopeLabel,
    scopeGroupId: scopeGroup?.id ?? null,
    scopeGroupName: scopeGroup?.name ?? null,
    // The scope control now lives in the shell header band (a single button),
    // not in the Mastery body's control row — so nothing flows down here.
    scopeControls: null,
  };

  return { ctx, scopeButton };
}
