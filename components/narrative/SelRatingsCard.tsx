"use client";

/**
 * The SEL report's rubric card: the teacher rates the scholar 1–10 on each of
 * the six SEL areas (shared/selRubric.ts), or marks one "not seen yet", and
 * may add a moment that shows it. The drafter turns the ratings into prose
 * from the rubric's words; parents never see a number.
 */
import { useState } from "react";
import { useMutation } from "convex/react";
import { Box, Button, Flex, Heading, HStack, Input, Text, VStack } from "@chakra-ui/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  MAX_SEL_MOMENT_CHARS,
  SEL_AREAS,
  SEL_LEVELS,
  SEL_RATING_GUIDE,
  isSelScore,
  selLevelOf,
  withSelRating,
  type SelArea,
  type SelAreaRating,
  type SelRatingEntry,
} from "@/shared/selRubric";
import { toaster } from "@/lib/toaster";
import { serverErrorMessage } from "@/lib/serverErrorMessage";

export function SelRatingsCard({
  narrativeId,
  firstName,
  ratings,
  locked,
}: {
  narrativeId: Id<"courseNarratives">;
  firstName: string;
  ratings: SelRatingEntry[];
  /** A draft is being written from these ratings; they can't change until it lands. */
  locked: boolean;
}) {
  const setRating = useMutation(api.courseNarratives.setSelRating).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.courseNarratives.get, { narrativeId: args.narrativeId });
    if (!current) return;
    store.setQuery(
      api.courseNarratives.get,
      { narrativeId: args.narrativeId },
      { ...current, selRatings: withSelRating(current.selRatings ?? [], args.area, { rating: args.rating, moment: args.moment }) },
    );
  });

  const save = (area: string, change: { rating?: SelAreaRating | null; moment?: string }) =>
    setRating({ narrativeId, area, ...change }).catch((e) =>
      toaster.error({ title: "Couldn't save that rating", description: serverErrorMessage(e) }),
    );

  const answered = ratings.filter((r) => r.rating !== undefined).length;

  return (
    <VStack align="stretch" gap={3}>
      <Box>
        <Flex justify="space-between" align="baseline" gap={3} wrap="wrap">
          <Heading size="md" color="navy.600" fontFamily="heading">
            Where {firstName} is this term
          </Heading>
          <Text fontSize="sm" color="charcoal.400" fontFamily="heading">
            {answered} of {SEL_AREAS.length} answered
          </Text>
        </Flex>
        <Text fontSize="sm" color="charcoal.400" fontFamily="body">
          {SEL_RATING_GUIDE} The draft describes each rating in words; parents never see the numbers.
        </Text>
        {locked && (
          <Text fontSize="sm" color="charcoal.600" fontFamily="body" mt={1}>
            A draft is being written from these ratings. You can change them once it&apos;s done.
          </Text>
        )}
      </Box>
      {SEL_AREAS.map((area) => (
        <AreaRow
          key={area.key}
          area={area}
          entry={ratings.find((r) => r.area === area.key)}
          locked={locked}
          onRate={(rating) => save(area.key, { rating })}
          onMoment={(moment) => save(area.key, { moment })}
        />
      ))}
    </VStack>
  );
}

function AreaRow({
  area,
  entry,
  locked,
  onRate,
  onMoment,
}: {
  area: SelArea;
  entry: SelRatingEntry | undefined;
  locked: boolean;
  onRate: (rating: SelAreaRating | null) => void;
  onMoment: (moment: string) => void;
}) {
  const rating = entry?.rating;
  const chosen = isSelScore(rating) ? selLevelOf(rating) : null;
  // Pressing the chosen answer again clears it.
  const pick = (value: SelAreaRating) => onRate(rating === value ? null : value);
  return (
    <Box borderTopWidth="1px" borderColor="gray.100" pt={3}>
      <Text fontFamily="heading" fontWeight="700" fontSize="sm" color="navy.600">
        {area.label}
      </Text>
      <Text fontSize="sm" color="charcoal.400" fontFamily="body">
        {area.summary}
      </Text>
      <HStack gap={3} wrap="wrap" align="flex-start" mt={2}>
        {SEL_LEVELS.map((level, i) => (
          <VStack key={level.name} gap={0.5} align="center">
            <HStack gap={1}>
              {[level.low, level.high].map((n) => (
                <Button
                  key={n}
                  size="sm"
                  minW={9}
                  px={0}
                  fontFamily="heading"
                  variant={rating === n ? "solid" : "outline"}
                  colorPalette={rating === n ? "violet" : "gray"}
                  aria-pressed={rating === n}
                  aria-label={`${area.label}: ${n}, ${level.name}`}
                  disabled={locked}
                  title={`${level.name}: ${area.exemplars[i]}`}
                  onClick={() => pick(n)}
                >
                  {n}
                </Button>
              ))}
            </HStack>
            <Text fontSize="sm" color="charcoal.400" fontFamily="heading">
              {level.name}
            </Text>
          </VStack>
        ))}
        <Button
          size="sm"
          fontFamily="heading"
          variant={rating === "not_seen" ? "solid" : "outline"}
          colorPalette={rating === "not_seen" ? "violet" : "gray"}
          aria-pressed={rating === "not_seen"}
          aria-label={`${area.label}: not seen yet`}
          disabled={locked}
          onClick={() => pick("not_seen")}
        >
          Not seen yet
        </Button>
      </HStack>
      {chosen && (
        <>
          <Text fontSize="sm" color="charcoal.600" fontFamily="body" mt={2}>
            <b>{chosen.level.name}:</b> {area.exemplars[chosen.index]}
          </Text>
          {/* Only a rated area has a moment: the draft describes a level, and the moment shows it. */}
          <MomentInput key={entry?.moment ?? ""} initial={entry?.moment ?? ""} label={area.label} locked={locked} onSave={onMoment} />
        </>
      )}
    </Box>
  );
}

/** The optional moment for one area, saved when the field loses focus or on Enter. */
function MomentInput({
  initial,
  label,
  locked,
  onSave,
}: {
  initial: string;
  label: string;
  locked: boolean;
  onSave: (moment: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const commit = () => {
    if (value.trim() !== initial.trim()) onSave(value);
  };
  return (
    <Input
      mt={2}
      size="sm"
      fontFamily="body"
      value={value}
      maxLength={MAX_SEL_MOMENT_CHARS}
      disabled={locked}
      placeholder="A moment that shows it (optional)"
      aria-label={`A moment that shows ${label}`}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
