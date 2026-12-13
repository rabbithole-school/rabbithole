"use client";

/**
 * The time column of the teacher Apps list: one stacked bar per scholar-built
 * app (building, then playing) with its total beside it, and the caption that
 * names the colours and picks the window. The colours are School › Screen
 * time's own (WEB_CHART_THEME.kinds), so building is the same blue there and
 * here; the numbers are the drawer's (appTime.ts), so a row and its drawer
 * never disagree.
 *
 * ONE SCALE FOR THE LIST. Each row reports its total in the chosen window to
 * a small store the page provides; every bar draws against the largest of
 * them (never under an hour, `barScaleMinutes`), so bars compare down the
 * list. Rows read their own time (useScholarAppDetail), so the store costs no
 * query, and only the bars re-render when the scale moves.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Box, HStack, Portal, Text, Tooltip } from "@chakra-ui/react";
import type { AppTimeSplit } from "@/convex/scholarBuiltApps";
import {
  Legend,
  Swatch,
  WEB_CHART_THEME,
} from "@/components/screenTime/ChartHost";
import { ViewToggle } from "@/components/ui/ViewToggle";
import {
  barFractions,
  barScaleMinutes,
  barSplitLabel,
  formatAppMinutes,
  splitMinutes,
  type AppTimeWindow,
} from "@/components/teacherApps/appTime";

const BUILDING_COLOR = WEB_CHART_THEME.kinds.building;
const PLAYING_COLOR = WEB_CHART_THEME.kinds.playing;

const WINDOW_ITEMS: { value: AppTimeWindow; label: string }[] = [
  { value: "week", label: "Last 7 days" },
  { value: "all", label: "All time" },
];

const WINDOW_PHRASE: Record<AppTimeWindow, string> = {
  week: "in the last 7 days",
  all: "in all",
};

// ── The shared scale ───────────────────────────────────────────────────────

type ScaleStore = {
  set: (key: string, minutes: number) => void;
  remove: (key: string) => void;
  subscribe: (listener: () => void) => () => void;
  getScale: () => number;
};

function createScaleStore(): ScaleStore {
  const totals = new Map<string, number>();
  const listeners = new Set<() => void>();
  let scale = barScaleMinutes([]);
  const recompute = () => {
    const next = barScaleMinutes(totals.values());
    if (next === scale) return;
    scale = next;
    for (const listener of listeners) listener();
  };
  return {
    set: (key, minutes) => {
      totals.set(key, minutes);
      recompute();
    },
    remove: (key) => {
      totals.delete(key);
      recompute();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getScale: () => scale,
  };
}

const AppTimeBarsContext = createContext<{
  timeWindow: AppTimeWindow;
  store: ScaleStore;
} | null>(null);

/** Wraps the list: the window every bar measures, and their shared scale. */
export function AppTimeBarsProvider({
  timeWindow,
  children,
}: {
  timeWindow: AppTimeWindow;
  children: ReactNode;
}) {
  const [store] = useState(createScaleStore);
  const value = useMemo(() => ({ timeWindow, store }), [timeWindow, store]);
  return (
    <AppTimeBarsContext.Provider value={value}>
      {children}
    </AppTimeBarsContext.Provider>
  );
}

const noSubscribe = () => () => {};

/** The window the list's bars measure, for a row to read its own time in
 *  (the drawer reads both windows). "Last 7 days" outside a provider. */
export function useAppTimeWindow(): AppTimeWindow {
  return useContext(AppTimeBarsContext)?.timeWindow ?? "week";
}

// ── The pieces ─────────────────────────────────────────────────────────────

/** The line above the list's rows: what the two colours are, and which
 *  window the bars measure. */
export function AppTimeBarsCaption({
  timeWindow,
  onWindowChange,
}: {
  timeWindow: AppTimeWindow;
  onWindowChange: (next: AppTimeWindow) => void;
}) {
  return (
    <HStack
      justify="flex-end"
      gap={4}
      rowGap={2}
      flexWrap="wrap"
      px={4}
      py={2.5}
      borderBottomWidth="1px"
      borderColor="gray.100"
    >
      <Legend
        items={[
          { label: "Building", swatch: <Swatch color={BUILDING_COLOR} /> },
          { label: "Playing", swatch: <Swatch color={PLAYING_COLOR} /> },
        ]}
      />
      <ViewToggle<AppTimeWindow>
        ariaLabel="Time shown in the bars"
        items={WINDOW_ITEMS}
        value={timeWindow}
        onChange={onWindowChange}
      />
    </HStack>
  );
}

/** One row's bar: building then playing against the list's scale, and the
 *  total beside it. An empty track and "—" when nothing was counted. */
export function AppTimeBar({
  rowKey,
  split,
}: {
  /** Unique per row (the app's session id). */
  rowKey: string;
  /** The chosen window's building vs playing (`useAppTimeWindow`). */
  split: AppTimeSplit;
}) {
  const context = useContext(AppTimeBarsContext);
  const timeWindow = context?.timeWindow ?? "week";
  const store = context?.store ?? null;
  const minutes = splitMinutes(split);

  useEffect(() => {
    if (!store) return;
    store.set(rowKey, minutes.total);
    return () => store.remove(rowKey);
  }, [store, rowKey, minutes.total]);

  const listScale = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.getScale() ?? 0,
    () => store?.getScale() ?? 0,
  );
  // Before this row's own report lands, the list's scale may not include it
  // yet; never let that frame overflow the track.
  const scale = Math.max(listScale, barScaleMinutes([minutes.total]));
  const fill = barFractions(minutes, scale);
  const splitLabel = barSplitLabel(minutes);
  const total = formatAppMinutes(minutes.total);

  return (
    <Tooltip.Root openDelay={200} closeDelay={0}>
      <Tooltip.Trigger asChild>
        <HStack
          gap={2.5}
          w="full"
          role="img"
          aria-label={
            minutes.total === 0
              ? `No time counted ${WINDOW_PHRASE[timeWindow]}`
              : `${total} ${WINDOW_PHRASE[timeWindow]}: ${splitLabel}`
          }
        >
          <Box
            flex={1}
            minW="48px"
            h="8px"
            borderRadius="full"
            bg="gray.100"
            overflow="hidden"
            display="flex"
          >
            <Box flexShrink={0} w={`${fill.building * 100}%`} bg={BUILDING_COLOR} />
            <Box flexShrink={0} w={`${fill.playing * 100}%`} bg={PLAYING_COLOR} />
          </Box>
          <Text
            w="52px"
            flexShrink={0}
            textAlign="end"
            fontSize="xs"
            fontFamily="heading"
            fontWeight="600"
            color={minutes.total === 0 ? "charcoal.300" : "charcoal.500"}
            fontVariantNumeric="tabular-nums"
            whiteSpace="nowrap"
          >
            {total}
          </Text>
        </HStack>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content fontFamily="heading" fontSize="xs">
            {splitLabel}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}
