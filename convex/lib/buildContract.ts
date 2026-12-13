// The activity's MISSION, stored as `activities.buildContract` (schema.ts):
// one validator + one normalizer so every writer (web editor, aide tools, unit
// tools, duplicate/fork) enforces the same limits. It is not secret — it is a
// design-time steering note, read alongside the brief.
//
// Shape per activity (TRA-519 B1):
//   • App activity: the builder's MODEL CONTRACT — 1–5 "must be true"
//     invariants, 0–8 freedoms, optional gate; 0–5 invariants when it has a
//     gate (a mission of gate + freedoms, e.g. a Quest co-design app step).
//   • Any other online activity: gate + freedoms only. Its "must be true"
//     items belong in the deliverable's criteria, so invariants must be empty.
//   • Every other kind (offline, game, web, …): no mission — no tutor session
//     to steer.
//
// Two shapes share the field. A non-empty `world` marks the WORLD shape
// (2026-11-23, app activities only): the world the app is a model of, what
// stays real (1–3 cause-and-effect truths, stored in `invariants`), the one
// open question scholars see, and the teacher's own limits. A world row stores
// `freedoms: []` and no `gate`: everything inside the world that is not a
// truth or a limit is the scholar's. Anything without a world is the MISSION
// shape above and keeps working exactly as before. Readers go through
// `resolveBuildContract`, never the raw fields.
import { v } from "convex/values";
import { isAppActivity } from "../../shared/appSurface";

export const BUILD_CONTRACT_LIMITS = {
  minInvariants: 1,
  maxInvariants: 5,
  maxFreedoms: 8,
  maxChars: 240,
} as const;

/** The world shape's limits. The question is short enough to always show whole. */
export const WORLD_CONTRACT_LIMITS = {
  maxWorldChars: 80,
  minTruths: 1,
  maxTruths: 3,
  maxQuestionChars: 90,
  maxLimits: 5,
} as const;

export const buildContractValidator = v.object({
  invariants: v.array(v.string()),
  freedoms: v.array(v.string()),
  gate: v.optional(v.string()),
  world: v.optional(v.string()),
  question: v.optional(v.string()),
  limits: v.optional(v.array(v.string())),
});

export type BuildContract = {
  /** Mission shape: Must be true. World shape: what stays real. */
  invariants: string[];
  /** Mission shape: Scholar owns. Always [] on a world row. */
  freedoms: string[];
  /** Mission shape only: the Mission line. */
  gate?: string;
  /** World shape: what the app is a model of. Non-empty marks the shape. */
  world?: string;
  /** World shape: the one open question scholars see. */
  question?: string;
  /** World shape: the teacher's own constraints, in their words. */
  limits?: string[];
};

/** A contract is in the world shape when its world is not blank. */
export function isWorldContract(
  contract: { world?: string | null } | null | undefined,
): boolean {
  return !!contract?.world?.trim();
}

function cleanList(items: readonly string[], label: string): string[] {
  const cleaned = items.map((item) => item.trim()).filter(Boolean);
  for (const item of cleaned) {
    if (item.length > BUILD_CONTRACT_LIMITS.maxChars) {
      throw new Error(
        `Each model-contract ${label} entry must be ${BUILD_CONTRACT_LIMITS.maxChars} characters or fewer.`,
      );
    }
  }
  return cleaned;
}

/** The world shape's write rules: on an app activity only, a world, 1–3
 *  truths and a question, with no freedoms and no gate. */
function normalizeWorldContract(
  raw: BuildContract,
  appActivity: boolean,
): BuildContract {
  if (!appActivity) {
    throw new Error(
      "A world applies only to an app activity: it is what the scholar's app is a model of.",
    );
  }
  const world = raw.world?.trim() ?? "";
  if (world.length > WORLD_CONTRACT_LIMITS.maxWorldChars) {
    throw new Error(
      `The world must be ${WORLD_CONTRACT_LIMITS.maxWorldChars} characters or fewer.`,
    );
  }
  const truths = cleanList(raw.invariants, "\"what stays real\"");
  if (
    truths.length < WORLD_CONTRACT_LIMITS.minTruths ||
    truths.length > WORLD_CONTRACT_LIMITS.maxTruths
  ) {
    throw new Error(
      `A world needs ${WORLD_CONTRACT_LIMITS.minTruths}–${WORLD_CONTRACT_LIMITS.maxTruths} things that stay real (got ${truths.length}).`,
    );
  }
  const question = raw.question?.trim() ?? "";
  if (!question) {
    throw new Error("A world needs the one question scholars see.");
  }
  if (question.length > WORLD_CONTRACT_LIMITS.maxQuestionChars) {
    throw new Error(
      `The question must be ${WORLD_CONTRACT_LIMITS.maxQuestionChars} characters or fewer.`,
    );
  }
  const limits = cleanList(raw.limits ?? [], "limit");
  if (limits.length > WORLD_CONTRACT_LIMITS.maxLimits) {
    throw new Error(
      `A world takes at most ${WORLD_CONTRACT_LIMITS.maxLimits} limits (got ${limits.length}).`,
    );
  }
  if (raw.freedoms.some((freedom) => freedom.trim())) {
    throw new Error(
      "A world has no \"scholar owns\" list: everything inside the world that is not a truth or a limit is the scholar's.",
    );
  }
  if (raw.gate?.trim()) {
    throw new Error(
      "A world has no mission line: the question is what scholars see.",
    );
  }
  return { invariants: truths, freedoms: [], world, question, limits };
}

export function normalizeBuildContract(
  raw: BuildContract,
  opts: { appActivity?: boolean } = { appActivity: true },
): BuildContract {
  const appActivity = opts.appActivity !== false;
  if (isWorldContract(raw)) return normalizeWorldContract(raw, appActivity);
  if (raw.question?.trim() || (raw.limits ?? []).some((limit) => limit.trim())) {
    throw new Error(
      "A question and limits belong to an app's world: set the world too.",
    );
  }
  const invariants = cleanList(raw.invariants, "\"must be true\"");
  const freedoms = cleanList(raw.freedoms, "\"scholar owns\"");
  if (appActivity) {
    // An app mission with a gate may carry no invariants (a Quest co-design
    // app step: "what it does first" + what the scholar owns); without a gate
    // the invariants ARE the mission, so at least one is required.
    const minInvariants = raw.gate?.trim()
      ? 0
      : BUILD_CONTRACT_LIMITS.minInvariants;
    if (
      invariants.length < minInvariants ||
      invariants.length > BUILD_CONTRACT_LIMITS.maxInvariants
    ) {
      throw new Error(
        `A model contract needs ${minInvariants}–${BUILD_CONTRACT_LIMITS.maxInvariants} "must be true" invariants (got ${invariants.length}).`,
      );
    }
  } else if (invariants.length > 0) {
    throw new Error(
      "For a non-app activity, put 'must be true' items in the deliverable's criteria; a mission here is a gate plus freedoms.",
    );
  }
  if (freedoms.length > BUILD_CONTRACT_LIMITS.maxFreedoms) {
    throw new Error(
      `A model contract takes at most ${BUILD_CONTRACT_LIMITS.maxFreedoms} "scholar owns" freedoms (got ${freedoms.length}).`,
    );
  }
  const gate = raw.gate?.trim() || undefined;
  if (gate && gate.length > BUILD_CONTRACT_LIMITS.maxChars) {
    throw new Error(
      `The model contract's gate must be ${BUILD_CONTRACT_LIMITS.maxChars} characters or fewer.`,
    );
  }
  return { invariants, freedoms, ...(gate ? { gate } : {}) };
}

/** True when a normalized non-app mission carries nothing worth storing. */
function isEmptyMission(contract: BuildContract): boolean {
  return (
    contract.invariants.length === 0 &&
    contract.freedoms.length === 0 &&
    !contract.gate
  );
}

/** Coerce a model-authored tool argument (loose JSON) into the contract
 *  shape before `normalizeBuildContract` validates it. A bare string for a
 *  list becomes a one-item list; anything non-object is "not supplied". */
export function parseBuildContractArg(raw: unknown): BuildContract | undefined {
  if (raw == null || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((x): x is string => typeof x === "string")
      : typeof value === "string"
        ? [value]
        : [];
  return {
    invariants: strings(r.invariants),
    freedoms: strings(r.freedoms),
    ...(typeof r.gate === "string" ? { gate: r.gate } : {}),
  };
}

/** The activity shape a write leaves the row in: legacy { kind: "vibecode" }
 * or { kind: "online", appActivity: true } are both app activities. */
export type ContractTarget = { kind: string; appActivity?: boolean | null };

/** Whether the activity can carry a mission: any online activity (app
 * activities included). */
export function canCarryMission(target: ContractTarget | null | undefined): boolean {
  return isAppActivity(target) || target?.kind === "online";
}

export function assertContractKind(
  target: ContractTarget | null | undefined,
  fields: { buildContract?: unknown; allowSilence?: boolean },
): void {
  if (fields.allowSilence === true && !isAppActivity(target)) {
    throw new Error("allowSilence applies only to app (build-an-app) activities.");
  }
  if (fields.buildContract != null && !canCarryMission(target)) {
    throw new Error(
      "A mission (gate and freedoms) applies only to online activities, which have a tutor session to steer.",
    );
  }
}

/**
 * The patch a writer applies for the two contract fields, given the shape the
 * row will have AFTER the write. `undefined` = not supplied (leave as is),
 * `null` = clear. Throws on a kind with no tutor session so a mission can
 * never be stranded on an activity nobody steers by; a non-app mission with
 * invariants throws (they belong in the deliverable's criteria), and an empty
 * non-app mission is stored as absent. `allowSilence: false` is
 * stored as absent (false is the default).
 *
 * allowSilence only means something under a contract (stay_silent is offered
 * only with one), so it is stored only when the row will HAVE a contract
 * after the write: the supplied one, else `existingContract` (an update's
 * current row; omit on create). Clearing the contract clears it too.
 */
export function buildContractPatch(
  target: ContractTarget | null | undefined,
  fields: {
    buildContract?: BuildContract | null;
    allowSilence?: boolean | null;
  },
  existingContract?: BuildContract | null,
): { buildContract?: BuildContract | undefined; allowSilence?: true | undefined } {
  const patch: {
    buildContract?: BuildContract | undefined;
    allowSilence?: true | undefined;
  } = {};
  const settingContract =
    fields.buildContract !== undefined && fields.buildContract !== null;
  const settingSilence = fields.allowSilence === true;
  if (settingContract || settingSilence) {
    assertContractKind(target, {
      buildContract: settingContract ? fields.buildContract : undefined,
      allowSilence: settingSilence,
    });
  }
  if (fields.buildContract !== undefined) {
    const normalized = fields.buildContract
      ? normalizeBuildContract(fields.buildContract, {
          appActivity: isAppActivity(target),
        })
      : undefined;
    patch.buildContract =
      normalized && !isEmptyMission(normalized) ? normalized : undefined;
  }
  const resultingContract =
    fields.buildContract !== undefined
      ? patch.buildContract
      : (existingContract ?? undefined);
  // Clearing the contract (null) clears a stored allowSilence with it.
  if (fields.allowSilence !== undefined || fields.buildContract === null) {
    patch.allowSilence =
      fields.allowSilence && resultingContract ? true : undefined;
  }
  return patch;
}

/** A stored contract as every reader sees it, in one of its two shapes:
 *  trimmed, blank lines dropped. The one place the raw fields are read. */
export type ResolvedBuildContract =
  | {
      shape: "world";
      world: string;
      /** The truths the app behaves by. Never shown to a scholar. */
      staysReal: string[];
      question: string;
      limits: string[];
    }
  | {
      shape: "mission";
      missionLine: string | null;
      mustBeTrue: string[];
      scholarOwns: string[];
    };

function readerLines(values: readonly string[] | null | undefined): string[] {
  return (values ?? [])
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

export function resolveBuildContract(contract: BuildContract): ResolvedBuildContract;
export function resolveBuildContract(
  contract: BuildContract | null | undefined,
): ResolvedBuildContract | null;
export function resolveBuildContract(
  contract: BuildContract | null | undefined,
): ResolvedBuildContract | null {
  if (!contract) return null;
  const world = contract.world?.trim();
  if (world) {
    return {
      shape: "world",
      world,
      staysReal: readerLines(contract.invariants),
      question: contract.question?.trim() ?? "",
      limits: readerLines(contract.limits),
    };
  }
  return {
    shape: "mission",
    missionLine: contract.gate?.trim() || null,
    mustBeTrue: readerLines(contract.invariants),
    scholarOwns: readerLines(contract.freedoms),
  };
}

/** The cause-and-effect truths of either shape: what stays real, or Must be
 *  true. */
export function contractTruths(resolved: ResolvedBuildContract | null): string[] {
  if (!resolved) return [];
  return resolved.shape === "world" ? resolved.staysReal : resolved.mustBeTrue;
}

/** Whether an app with this contract gets generated mission criteria (the
 *  "Your mission" labels): a mission-shape contract with Must be true lines.
 *  A world row never does; its question takes their place. */
export function contractGetsMissionCriteria(
  contract: BuildContract | null | undefined,
): boolean {
  const resolved = resolveBuildContract(contract);
  return resolved?.shape === "mission" && resolved.mustBeTrue.length > 0;
}

/**
 * A stored mission as people read it, under the activity editor's own labels
 * (components/nodeEditor/MissionFields.tsx): Mission = `gate`, Must be true =
 * `invariants`, Scholar owns = `freedoms`. Trimmed, blank lines dropped. Read
 * by the teacher Apps page (scholarBuiltApps.appDetail) and the staff aide's
 * transcript read (lib/scholarReads.ts), so both name the same lines. A thin
 * adapter over `resolveBuildContract`: a world row reads as its truths, with
 * no mission line and nothing listed as scholar-owned.
 */
export function missionForReaders(contract: BuildContract): {
  mission: string | null;
  mustBeTrue: string[];
  scholarOwns: string[];
} {
  const resolved = resolveBuildContract(contract);
  if (resolved.shape === "world") {
    return { mission: null, mustBeTrue: resolved.staysReal, scholarOwns: [] };
  }
  return {
    mission: resolved.missionLine,
    mustBeTrue: resolved.mustBeTrue,
    scholarOwns: resolved.scholarOwns,
  };
}
