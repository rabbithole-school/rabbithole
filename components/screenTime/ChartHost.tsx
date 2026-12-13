"use client";

/**
 * Putting a screen-time chart on a web page: measure the width, draw the SVG
 * a pure builder in shared/screenTimeCharts.ts returns, lay a hover over its
 * hit boxes, and label it with a legend of colour swatches. Used by School ›
 * Screen time (app/school/screen-time/charts.tsx) and the teacher Apps page's
 * app drawer, so a minute of app building is the same colour on both.
 */

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Box, HStack, Text } from "@chakra-ui/react";
import { LIGHT_CHART_THEME, type HitBox } from "@/shared/screenTimeCharts";

/** The web app is light-only; DARK_CHART_THEME is there for a dark surface. */
export const WEB_CHART_THEME = LIGHT_CHART_THEME;

/**
 * The theme with the page's own font, so on screen the SVG text matches the
 * page (next/font gives Hanken Grotesk a generated family name).
 */
export function usePageTheme() {
  // The SVG draws only after the width is measured on the client, so reading
  // the body's font here never reaches a server render.
  const [fontFamily] = useState(() =>
    typeof document === "undefined"
      ? WEB_CHART_THEME.fontFamily
      : getComputedStyle(document.body).fontFamily.replace(/"/g, "'") ||
        WEB_CHART_THEME.fontFamily,
  );
  return useMemo(() => ({ ...WEB_CHART_THEME, fontFamily }), [fontFamily]);
}

/** The measured width of the element the ref is put on; 0 until measured. */
export function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    observer.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** An SVG string from a shared builder, with a tooltip over its hit boxes. */
export function SvgWithHover<H extends HitBox>({
  svg,
  hits,
  tooltip,
}: {
  svg: string;
  hits: readonly H[];
  tooltip: (hit: H) => ReactNode;
}) {
  const [hover, setHover] = useState<H | null>(null);
  return (
    <Box position="relative" onMouseLeave={() => setHover(null)}>
      {/* The SVG is built from escaped text by shared/screenTimeCharts.ts. */}
      <Box lineHeight={0} dangerouslySetInnerHTML={{ __html: svg }} />
      {hits.map((hit, index) => (
        <Box
          key={index}
          position="absolute"
          left={`${hit.x}px`}
          top={`${hit.y}px`}
          width={`${hit.width}px`}
          height={`${hit.height}px`}
          onMouseEnter={() => setHover(hit)}
        />
      ))}
      {hover ? (
        <Box
          position="absolute"
          left={`${hover.x + hover.width / 2}px`}
          top={`${hover.y}px`}
          transform="translate(-50%, calc(-100% - 8px))"
          bg="white"
          borderWidth="1px"
          borderColor="gray.200"
          borderRadius="6px"
          boxShadow="md"
          px={3}
          py={2}
          zIndex={2}
          pointerEvents="none"
          whiteSpace="nowrap"
          fontFamily="body"
          fontSize="sm"
          lineHeight="1.45"
          color="charcoal.500"
        >
          {tooltip(hover)}
        </Box>
      ) : null}
    </Box>
  );
}

/** A legend's colour square; hatched for time that is shown but not counted. */
export function Swatch({ color, hatch = false }: { color: string; hatch?: boolean }) {
  return (
    <Box
      as="span"
      display="inline-block"
      w="10px"
      h="10px"
      borderRadius="2px"
      bg={color}
      backgroundImage={
        hatch
          ? "repeating-linear-gradient(135deg, transparent 0 2px, white 2px 4px)"
          : undefined
      }
    />
  );
}

export function Legend({ items }: { items: { label: string; swatch: ReactNode }[] }) {
  return (
    <HStack gap={4} wrap="wrap" fontFamily="body" fontSize="sm" color="charcoal.500">
      {items.map((item) => (
        <HStack key={item.label} gap={1.5}>
          {item.swatch}
          <Text>{item.label}</Text>
        </HStack>
      ))}
    </HStack>
  );
}

/** "Mon, Nov 17" for a "YYYY-MM-DD" day key. */
export function dayKeyLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
