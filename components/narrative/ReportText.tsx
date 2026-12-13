/**
 * A shared report's text as a family reads it, in the parent portal and the
 * printable PDF. A subject report keeps its four parallels (Core, Connections,
 * Practice, Identity) and Next term as heading lines inside its one body; those
 * lines are set as small headings here, and every other line reads as written.
 * A report with no heading lines (SEL, older prose, legacy rubric sections)
 * renders exactly as plain text did before.
 */
import { Box, Text } from "@chakra-ui/react";
import { isReportHeading } from "@/convex/lib/parentReport";

type Block = { heading: true; text: string } | { heading: false; text: string };

function blocks(body: string): Block[] {
  const out: Block[] = [];
  let run: string[] = [];
  const flush = () => {
    const text = run.join("\n").replace(/^\n+|\n+$/g, "");
    if (text) out.push({ heading: false, text });
    run = [];
  };
  for (const line of body.split("\n")) {
    if (isReportHeading(line)) {
      flush();
      out.push({ heading: true, text: line.trim() });
    } else run.push(line);
  }
  flush();
  return out;
}

const bodyText = {
  fontFamily: "body",
  fontSize: "sm",
  color: "charcoal.500",
  lineHeight: "1.6",
  whiteSpace: "pre-wrap",
} as const;

export function ReportText({ body }: { body: string }) {
  const parts = blocks(body);
  if (!parts.some((p) => p.heading)) return <Text {...bodyText}>{body}</Text>;
  return (
    <Box>
      {parts.map((p, i) =>
        p.heading ? (
          <Text key={i} fontFamily="heading" fontWeight="600" fontSize="sm" color="charcoal.600" mt={i === 0 ? 0 : 4} mb={1}>
            {p.text}
          </Text>
        ) : (
          <Text key={i} {...bodyText}>
            {p.text}
          </Text>
        ),
      )}
    </Box>
  );
}
