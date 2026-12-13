"use client";

/**
 * Teacher ratings on the three-step scale (reading fluency's and oral
 * communication's parts): the pill a rating is drawn as, the cells a rated
 * row shows where a graded row shows its level, and the body a rated part
 * opens to (its description, the three-way choice, a note, who rated it and
 * when, and Clear). The ONE rendering of a rating (T1): the profile table
 * opens a part's row to it and the class matrix's side panel shows it for the
 * selected cell.
 *
 * A part the scorer suggests a rating for (Clarity and Delivery, from
 * Decibel meter takes) shows "Suggested: In progress" in quiet text while
 * unrated, never as a pill, and opens to the suggestion's points and takes
 * with Confirm; picking another rating works as on any part. Either writes a
 * normal rating. Once rated, the opened part still shows the suggestion's points and takes in a
 * quiet section, with "Suggested: {value}" only when it differs, and a button
 * to change to a newer one.
 */

import { useState } from "react";
import NextLink from "next/link";
import { useSearchParams } from "next/navigation";
import { Box, Button, Flex, Input, Link as ChakraLink, Text, VStack, type StackProps } from "@chakra-ui/react";
import type { CompetencyRow, CompetencySuggestion } from "@/convex/competencyScores";
import {
  COMPETENCY_RATINGS,
  competencyRatingLabel,
  isCompetencyRating,
  type CompetencyRating,
} from "@/shared/competencyFrameworks";
import type { RatingSummary } from "@/shared/competencyLevels";
import { competencyRatingColors } from "@/components/practice/masteryLevelColor";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { DesignActivityButton } from "@/components/aide/DesignActivityButton";
import {
  NOT_RATED,
  pieceHref,
  ratedByText,
  ratingSummaryText,
  ratingSummaryTitle,
  shortDate,
  shownSuggestion,
  suggestedText,
} from "@/components/competency/competencyDisplay";
import { PointList, type PieceSourceScholar } from "@/components/competency/CompetencyRowDetail";

/** Set (or with `rating: null`, clear) a teacher's rating of one competency for the caller's scholar. */
export type SetCompetencyRating = (
  competency: string,
  rating: CompetencyRating | null,
  note?: string,
) => Promise<void>;

/** A rating as a quiet pill on its own wash. */
export function RatingPill({ rating }: { rating: CompetencyRating }) {
  const { bg, fg } = competencyRatingColors(rating);
  return (
    <Box
      as="span"
      display="inline-block"
      px={2}
      py={0.5}
      borderRadius="full"
      bg={bg}
      color={fg}
      fontFamily="heading"
      fontSize="xs"
      fontWeight="600"
      whiteSpace="nowrap"
    >
      {competencyRatingLabel(rating)}
    </Box>
  );
}

/** Quiet text across the caller's two number columns. */
function QuietCells({ text, title }: { text: string; title?: string }) {
  return (
    <Text gridColumn="span 2" fontFamily="body" fontSize="xs" color="fg.muted" textAlign="center" title={title}>
      {text}
    </Text>
  );
}

/**
 * A part's rating, "Suggested: In progress" while unrated with a suggestion,
 * or "Not rated". Spans two columns of the caller's grid.
 */
export function RatingCells({
  rating,
  suggestion,
}: {
  rating: CompetencyRating | null;
  suggestion?: Pick<CompetencySuggestion, "rating"> | null;
}) {
  if (rating === null && suggestion) {
    return <QuietCells text={suggestedText(suggestion.rating)} title="Not rated yet. Open to confirm or change it." />;
  }
  if (rating === null) return <QuietCells text={NOT_RATED} />;
  return (
    <Flex gridColumn="span 2" justify="center">
      <RatingPill rating={rating} />
    </Flex>
  );
}

/** A teacher-rated parent: "2 of 4 proficient", or "Not rated". Spans two columns. */
export function RatingSummaryCells({ summary }: { summary: RatingSummary | null }) {
  const rated = summary !== null && summary.rated > 0;
  return (
    <Text
      gridColumn="span 2"
      fontFamily={rated ? "heading" : "body"}
      fontSize={rated ? "sm" : "xs"}
      fontWeight={rated ? "600" : undefined}
      color={rated ? "charcoal.700" : "fg.muted"}
      textAlign="center"
      whiteSpace="nowrap"
      title={ratingSummaryTitle(summary)}
    >
      {ratingSummaryText(summary)}
    </Text>
  );
}

const RATING_ITEMS = COMPETENCY_RATINGS.map((r) => ({ value: r.value as string, label: r.label }));

/** A suggestion's points, each with the take it rests on (linked where the read resolved it). */
function SuggestionPoints({
  suggestion,
  scholar,
  title = "From the takes",
}: {
  suggestion: CompetencySuggestion;
  scholar?: PieceSourceScholar;
  title?: string;
}) {
  const inst = useSearchParams().get("inst") ?? null;
  const byRef = new Map(suggestion.pieces.map((p) => [p.refId, p]));
  return (
    <PointList
      title={title}
      points={suggestion.points}
      sourceOf={(p) => {
        const take = p.refId ? byRef.get(p.refId) : undefined;
        if (!take) return null;
        const href = scholar ? pieceHref(take.link, scholar, inst) : null;
        return (
          <Text as="span" color="fg.muted" fontSize="xs">
            {" · "}
            {href ? (
              <ChakraLink asChild color="violet.700" textDecoration="underline" textDecorationColor="violet.200" textUnderlineOffset="2px">
                <NextLink href={href}>{take.title}</NextLink>
              </ChakraLink>
            ) : (
              take.title
            )}
            {` · ${shortDate(take.date)}`}
          </Text>
        );
      }}
    />
  );
}

/**
 * What a teacher-rated part opens to. A click on a rating saves it at once,
 * with the note as typed; "Save note" saves a changed note on the current
 * rating; Clear removes the rating. A suggestion (`shownSuggestion`) sits
 * above the choice with its points and one button that saves it as the
 * rating. `onAskAide`: the part still wants Decibel meter takes.
 */
export function RatingDetail({
  row,
  onSetRating,
  scholar,
  onAskAide,
  ...stackProps
}: {
  row: Pick<CompetencyRow, "competency" | "label" | "description" | "rating" | "rated" | "suggestion">;
  onSetRating: SetCompetencyRating;
  /** Whose takes these are, for their links; absent leaves the titles unlinked. */
  scholar?: PieceSourceScholar;
  onAskAide?: () => void;
} & Omit<StackProps, "children">) {
  const savedNote = row.rated?.note ?? "";
  const [note, setNote] = useState(savedNote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (rating: CompetencyRating | null) => {
    setSaving(true);
    setError(null);
    try {
      await onSetRating(row.competency, rating, rating === null ? undefined : note.trim() || undefined);
      if (rating === null) setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the rating.");
    } finally {
      setSaving(false);
    }
  };

  const quiet = { variant: "ghost" as const, size: "xs" as const, fontFamily: "heading", fontSize: "sm", px: 1.5 };
  const shown = shownSuggestion(row);

  return (
    <VStack align="stretch" gap={2.5} {...stackProps}>
      {row.description && (
        <Text fontFamily="body" fontSize="sm" color="charcoal.600">
          {row.description}
        </Text>
      )}
      {shown && !shown.rated && (
        <VStack align="stretch" gap={2}>
          <Box>
            <Text fontFamily="heading" fontSize="sm" fontWeight="600" color="charcoal.700">
              {suggestedText(shown.suggestion.rating)}
            </Text>
            <Text fontFamily="body" fontSize="xs" color="fg.muted">
              Read from Decibel meter takes. It counts once you confirm it or pick another rating.
            </Text>
          </Box>
          <SuggestionPoints suggestion={shown.suggestion} scholar={scholar} />
          <Button
            size="xs"
            variant="outline"
            colorPalette="violet"
            fontFamily="heading"
            fontSize="sm"
            alignSelf="flex-start"
            onClick={() => save(shown.suggestion.rating)}
            loading={saving}
          >
            {`Confirm ${competencyRatingLabel(shown.suggestion.rating)}`}
          </Button>
        </VStack>
      )}
      {shown?.rated && (
        <VStack align="stretch" gap={2}>
          {shown.differs && (
            <Text fontFamily="body" fontSize="xs" color="fg.muted">
              {suggestedText(shown.suggestion.rating)}
            </Text>
          )}
          <SuggestionPoints suggestion={shown.suggestion} scholar={scholar} title="From their Decibel meter takes" />
          {shown.offer && (
            <Button
              size="xs"
              variant="ghost"
              colorPalette="violet"
              fontFamily="heading"
              fontSize="sm"
              alignSelf="flex-start"
              onClick={() => save(shown.suggestion.rating)}
              loading={saving}
            >
              {`Change to ${competencyRatingLabel(shown.suggestion.rating)}`}
            </Button>
          )}
        </VStack>
      )}
      <Box opacity={saving ? 0.6 : 1} pointerEvents={saving ? "none" : undefined}>
        <ViewToggle
          items={RATING_ITEMS}
          value={row.rating ?? ""}
          onChange={(value) => {
            if (isCompetencyRating(value) && value !== row.rating) void save(value);
          }}
          ariaLabel={`${row.label} rating`}
        />
      </Box>
      <Flex gap={2} align="center" wrap="wrap">
        <Input
          size="xs"
          flex="1"
          minW="10rem"
          placeholder="Note (optional)"
          aria-label={`${row.label} note`}
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
          disabled={saving}
          fontFamily="body"
          fontSize="sm"
        />
        {row.rating !== null && note.trim() !== savedNote && (
          <Button {...quiet} color="violet.700" onClick={() => save(row.rating)} loading={saving}>
            Save note
          </Button>
        )}
      </Flex>
      {row.rated && (
        <Flex align="center" gap={2} wrap="wrap">
          <Text fontFamily="body" fontSize="xs" color="fg.muted">
            {ratedByText(row.rated)}
          </Text>
          <Button {...quiet} color="charcoal.500" ml={-1} onClick={() => save(null)} loading={saving}>
            Clear
          </Button>
        </Flex>
      )}
      {onAskAide && (
        <DesignActivityButton onClick={onAskAide}>Design a presenting activity with the aide</DesignActivityButton>
      )}
      {error && (
        <Text fontFamily="body" fontSize="xs" color="red.600">
          {error}
        </Text>
      )}
    </VStack>
  );
}
