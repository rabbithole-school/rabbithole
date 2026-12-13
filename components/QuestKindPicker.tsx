"use client";

/**
 * What a Quest will be: "An app" / "A presentation" / "A Python program", as
 * one radio group. Used by the scholar's proposal card in a chat
 * (QuestProposalCard) and by the teacher's offer on the Quests board
 * (QuestsTab), so a kid and a teacher pick a Quest's kind the same way.
 * Words: shared/questRows.ts.
 */

import { Box, HStack } from "@chakra-ui/react";
import { Check } from "@phosphor-icons/react";
import { QUEST_KINDS, questKindLabel, type QuestKind } from "@/shared/questRows";

export function QuestKindPicker({
  value,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  value: QuestKind;
  onChange: (kind: QuestKind) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <HStack
      role="radiogroup"
      aria-label={ariaLabel}
      gap={0.5}
      p={0.5}
      bg="gray.100"
      borderRadius="lg"
      wrap="wrap"
    >
      {QUEST_KINDS.map((option) => {
        const on = option === value;
        return (
          <Box
            key={option}
            as="button"
            role="radio"
            aria-checked={on}
            aria-disabled={disabled || undefined}
            display="inline-flex"
            alignItems="center"
            gap={1}
            px={3}
            py={1}
            borderRadius="md"
            fontFamily="heading"
            fontSize="sm"
            fontWeight="600"
            whiteSpace="nowrap"
            cursor={disabled ? "default" : "pointer"}
            bg={on ? "white" : "transparent"}
            color={on ? "violet.700" : "charcoal.500"}
            boxShadow={on ? "0 1px 2px rgba(16, 24, 40, 0.14)" : undefined}
            onClick={() => {
              if (!disabled) onChange(option);
            }}
          >
            {on && <Check size={12} weight="bold" />}
            {questKindLabel(option)}
          </Box>
        );
      })}
    </HStack>
  );
}
