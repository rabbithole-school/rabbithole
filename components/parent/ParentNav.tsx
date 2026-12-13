"use client";

import type { ReactNode } from "react";
import type { EnrollmentStanding } from "@/convex/lib/enrollmentStanding";
import { Box, chakra, HStack, Text, VisuallyHidden } from "@chakra-ui/react";
import {
  Backpack,
  BookOpenText,
  CalendarBlank,
  ChatsCircle,
  DeviceTablet,
  Files,
  House,
  GraduationCap,
  ImageSquare,
  Notebook,
  TreeStructure,
} from "@phosphor-icons/react";
import type { Id } from "@/convex/_generated/dataModel";
import { Avatar } from "@/components/Avatar";
import {
  parentVisibleTabs,
  parentTabLabel,
  type ParentPortalMode,
  type ParentTab,
} from "@/components/parent/parentTabs";
import {
  TopNavTabs,
  type TopNavItem,
} from "@/components/ui/TopNavTabs";

export interface ParentChild {
  _id: Id<"users">;
  name: string;
  image: string | null;
  enrollmentStanding: EnrollmentStanding;
}

const PARENT_TAB_ICONS: Record<
  | "home"
  | "bunnypad"
  | "records"
  | "portfolio"
  | "reports"
  | "math"
  | "reading"
  | "homework"
  | "calendar"
  | "messages"
  | "admissions",
  ReactNode
> = {
  home: <House size={16} />,
  bunnypad: <DeviceTablet size={16} />,
  records: <Files size={16} />,
  portfolio: <ImageSquare size={16} />,
  reports: <Notebook size={16} />,
  math: <TreeStructure size={16} />,
  reading: <BookOpenText size={16} />,
  homework: <Backpack size={16} />,
  calendar: <CalendarBlank size={16} />,
  messages: <ChatsCircle size={16} />,
  admissions: <GraduationCap size={16} />,
};

export function ParentNavTabs({
  activeKey,
  messagesUnread,
  mode,
  childId,
  hrefQuery,
  onNavigate,
  onHomeNavigate,
}: {
  activeKey: ParentTab;
  messagesUnread: boolean;
  mode: ParentPortalMode;
  childId: Id<"users"> | null;
  /**
   * The query string every tab href carries (`?child=…`, or `?remote=…` in a
   * staff preview). Defaults to `?child=<childId>` when a child is active.
   */
  hrefQuery?: string;
  onNavigate: (key: ParentTab) => void;
  onHomeNavigate: () => void;
}) {
  const items: TopNavItem<ParentTab>[] = parentVisibleTabs(mode).map(
    (key) => ({
      key,
      label: parentTabLabel(key),
      icon: PARENT_TAB_ICONS[key as keyof typeof PARENT_TAB_ICONS],
      indicator:
        key === "messages" && messagesUnread ? (
          <>
            <Box
              w={2}
              h={2}
              ml={1.5}
              borderRadius="full"
              bg="violet.500"
              aria-hidden="true"
            />
            <VisuallyHidden>Unread messages</VisuallyHidden>
          </>
        ) : undefined,
    }),
  );
  // A single tab needs no strip. The applicant header already reads
  // "Admissions", so their one tab is not repeated here.
  if (items.length <= 1) return null;

  const query = hrefQuery ?? (childId ? `?child=${childId}` : "");
  const hrefForKey = (key: ParentTab) => `/parent/${key}${query}`;

  return (
    <TopNavTabs
      items={items}
      activeKey={activeKey}
      ariaLabel="Parent sections"
      hrefForKey={hrefForKey}
      onNavigate={onNavigate}
      homeHref={`/parent${query}`}
      onHomeNavigate={onHomeNavigate}
    />
  );
}

export function ParentChildSwitcher({
  childOptions,
  activeChild,
  onSelect,
}: {
  childOptions: ParentChild[];
  activeChild: Id<"users"> | null;
  onSelect: (childId: Id<"users">) => void;
}) {
  if (childOptions.length <= 1) return null;

  return (
    <HStack
      role="group"
      aria-label="Choose child"
      gap={0.5}
      p={0.5}
      bg="gray.100"
      borderRadius="full"
      flexShrink={0}
    >
      {childOptions.map((child) => {
        const active = child._id === activeChild;
        return (
          <chakra.button
            key={child._id}
            type="button"
            aria-label={`View ${child.name}`}
            aria-pressed={active}
            onClick={() => onSelect(child._id)}
            display="inline-flex"
            alignItems="center"
            gap={1.5}
            minH={7}
            px={{ base: 1, lg: 2 }}
            py={0.5}
            borderRadius="full"
            bg={active ? "white" : "transparent"}
            shadow={active ? "xs" : "none"}
            color={active ? "violet.700" : "charcoal.500"}
            cursor="pointer"
            transition="background 0.12s"
            _hover={active ? undefined : { bg: "blackAlpha.50" }}
          >
            <Avatar
              name={child.name}
              src={child.image ?? undefined}
              size="2xs"
              colorKey={child._id}
            />
            <Text
              display={{ base: "none", lg: "block" }}
              fontFamily="heading"
              fontWeight={active ? "700" : "500"}
              fontSize="xs"
              whiteSpace="nowrap"
            >
              {child.name}
            </Text>
          </chakra.button>
        );
      })}
    </HStack>
  );
}
