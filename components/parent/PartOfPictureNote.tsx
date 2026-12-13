"use client";

import Link from "next/link";
import { Box, Text } from "@chakra-ui/react";
import { SCHOOL_AWAY_FROM_RABBITHOLE } from "@/shared/partOfPicture";

/**
 * The parent portal's standing note that these pages are only part of the
 * child's picture: what Rabbithole holds is the work done in it and what
 * teachers have added, while much of school happens on paper, out loud and
 * with hands-on materials. Shown, in the same words, on the Home, Progress,
 * Portfolio and Math tabs (components/ParentDashboard.tsx). Quiet and not
 * dismissible. Names no teacher; the link goes to the portal's Messages tab.
 * The parent aide says the same thing (shared/partOfPicture.ts).
 */

/** The note's words for one child, by first name, with no pronouns. */
export function pictureNoteCopy(firstName: string) {
  return {
    heading: `This is part of ${firstName}'s picture.`,
    body: `These pages show the work ${firstName} does in Rabbithole and the pieces teachers have added so far. ${SCHOOL_AWAY_FROM_RABBITHOLE}, and we are still adding that work here. For the whole picture, `,
    linkText: `ask ${firstName}'s teachers`,
  };
}

export function PartOfPictureNote({
  childName,
  messagesHref,
  bodyFor,
}: {
  /** The child's display name; the note uses the first name. */
  childName: string;
  /** The portal's Messages tab, carrying the page's `?child=` query. */
  messagesHref: string;
  /** A page-specific middle sentence, by first name, ending where the
   *  "ask {First}'s teachers" link continues it. Defaults to the shared body. */
  bodyFor?: (firstName: string) => string;
}) {
  const firstName = childName.trim().split(/\s+/)[0] || "your child";
  const copy = pictureNoteCopy(firstName);
  if (bodyFor) copy.body = bodyFor(firstName);
  return (
    <Box borderWidth="1px" borderColor="border.default" borderRadius="lg" bg="bg.default" px={4} py={3}>
      <Text fontFamily="body" fontSize="sm" color="charcoal.600" lineHeight="1.6">
        <Text as="span" fontWeight="600" color="charcoal.700">
          {copy.heading}
        </Text>{" "}
        {copy.body}
        <Link href={messagesHref} style={{ color: "var(--chakra-colors-violet-600)", textDecoration: "underline" }}>
          {copy.linkText}
        </Link>
        .
      </Text>
    </Box>
  );
}
