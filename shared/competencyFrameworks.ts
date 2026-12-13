/**
 * Competency frameworks — the "standards lens" as data.
 *
 * A framework is an ordered list of competencies, each placed on a grade
 * scale in half grades (Common Core for reading and writing, NGSS for
 * science): kindergarten is 0, and finishing all of grade N's expectations
 * reads N + 1.0 — the same scale as `mathLevel`, so a typical end-of-grade-4
 * writer reads 5.0.
 *
 * The scorer (convex/competencyScoring.ts) reads only this shape: which
 * competencies carry descriptors, what kind of evidence each draws on, which
 * ones roll up from children, which standards name the scale
 * (`standardsName`) and which work counts (`evidenceScope`).
 *
 * `evidence`:
 *   - "writing": the child's own extended writing (writing boxes, scans,
 *     submitted text).
 *   - "answers": the child's answers to questions in tutor sessions.
 *   - "reasoning": the child's reasoning wherever it shows — answers to the
 *     tutor, writing boxes, submitted text and scans alike. Dictated and
 *     tutor-transcribed pieces count (only spelling-bound competencies,
 *     `ownSpellingOnly`, refuse them).
 *   - "teacher": a teacher rates it by hand, whenever they want, on the
 *     competency's `scale` (table: competencyRatings). Never sent to a model
 *     and never on the grade scale. The scorer skips these.
 *   - "none_yet": nothing in the record measures it yet. Listed anyway so
 *     every surface can show an honest "No data" row instead of hiding it.
 *     The scorer skips these.
 *
 * The fit check sees every piece for every competency; `evidence` tells it
 * which kinds a competency usually draws on (competencyPrompts.ts →
 * competencySummary), and `ownSpellingOnly` is the one hard filter in code.
 *
 * A competency with children (`writing`, `critical_thinking`) is never scored
 * by a model: its level is computed from its children at read time
 * (shared/competencyLevels.ts → rollupLevel), once `rollupMin` of them have one. A teacher-rated parent
 * (`reading_fluency`, `oral_communication`) has no level at all: surfaces
 * show how many of its parts are rated and proficient (ratingSummary).
 *
 * Descriptors are condensed from the Common Core ELA standards (codes kept in
 * the text) and describe what work must show to MEET each grade, not to be
 * exemplary.
 */

export type CompetencyEvidence = "writing" | "answers" | "reasoning" | "teacher" | "none_yet";

/**
 * How a competency is measured. "grade" (the default when absent): the half
 * grade scale above. "three_step": a teacher's rating on COMPETENCY_RATINGS.
 */
export type CompetencyScale = "grade" | "three_step";

/** The three-step scale, in order, with the words every surface shows. */
export const COMPETENCY_RATINGS = [
  { value: "developing", label: "Developing" },
  { value: "in_progress", label: "In progress" },
  { value: "proficient", label: "Proficient" },
] as const;

export type CompetencyRating = (typeof COMPETENCY_RATINGS)[number]["value"];

/** Whether `value` is one of the three ratings. */
export function isCompetencyRating(value: unknown): value is CompetencyRating {
  return COMPETENCY_RATINGS.some((r) => r.value === value);
}

/** "Developing", "In progress" or "Proficient". */
export function competencyRatingLabel(rating: CompetencyRating): string {
  return COMPETENCY_RATINGS.find((r) => r.value === rating)?.label ?? rating;
}

/** Grade → what meeting that grade looks like. Keys 0 (K) through 8. */
export type GradeDescriptors = Readonly<Record<number, string>>;

export interface Competency {
  key: string;
  /** Sentence case, as every surface shows it. */
  label: string;
  /** The competency this one rolls up into. */
  parent?: string;
  evidence: CompetencyEvidence;
  /** Absent means "grade". "three_step" goes with `evidence: "teacher"`. */
  scale?: CompetencyScale;
  /** One line a teacher rates against (teacher-rated competencies). */
  description?: string;
  /** The standards strands the descriptors draw on (shown to the scorer). */
  standards?: string;
  /** Present on every model-scored competency; absent on roll-ups and none_yet. */
  descriptors?: GradeDescriptors;
  /**
   * Only pieces whose spelling and punctuation are the child's own (typed by
   * them or handwritten; never answers, dictated or tutor-transcribed). Applied
   * in code after the fit check (competencyPrompts.ts → parseFitReply).
   */
  ownSpellingOnly?: boolean;
  /** One line the fit check reads beside the descriptors, when it needs a reminder of when this is elicited. */
  fitGuidance?: string;
  /**
   * A roll-up parent: how many children need a level before it shows one
   * (shared/competencyLevels.ts → rollupLevel). Required on every parent of
   * graded children (the framework test checks it).
   */
  rollupMin?: number;
  /**
   * One quiet line shown with the level, in the teacher's detail and on the
   * family page: a caveat about how far the level can be read on its own.
   */
  note?: { teacher: string; family: string };
  /**
   * A teacher-rated part the scorer may SUGGEST a rating for, and from what:
   * "decibel_meter" reads the scholar's filed Decibel meter takes (at least
   * MIN_SUGGESTION_TAKES of them; convex/competencyScoring.ts). A suggestion
   * is a starting point a teacher confirms or changes; it never counts as the
   * rating and never reaches a family or a report.
   */
  suggestedFrom?: "decibel_meter";
}

export interface CompetencyFramework {
  key: string;
  label: string;
  /** Bump when descriptors or competencies change, so stored rows re-score. */
  version: number;
  /** The standards the grade scale reads against, as the placement prompt names them. Absent: "Common Core". */
  standardsName?: string;
  /**
   * Which of the scholar's work the scorer reads. Absent: all of it.
   * "science": only sessions and scans that carry a note tagged with an NGSS
   * expectation (convex/competencyEvidence.ts), so a scholar's stories never
   * stand in for their science.
   */
  evidenceScope?: "science";
  competencies: readonly Competency[];
}

/** Lowest and highest grades a descriptor ladder covers (K–8). */
export const DESCRIPTOR_MIN_GRADE = 0;
export const DESCRIPTOR_MAX_GRADE = 8;
/** The scale's ceiling: finishing grade 8 reads 9.0. */
export const COMPETENCY_LEVEL_MAX = 9;

/** Same descriptor text for a run of grades the standards don't separate. */
function span(from: number, to: number, text: string): Record<number, string> {
  const out: Record<number, string> = {};
  for (let g = from; g <= to; g++) out[g] = text;
  return out;
}

/**
 * Critical thinking and the writing traits are read from the same pieces, and
 * a spike found their levels ordering scholars almost identically, so the
 * level is shown with this caveat.
 */
const CRITICAL_THINKING_NOTE = {
  teacher:
    "This tends to move with the writing level, because both are read from the same work. Change it if you see different in class.",
  family: "This tends to move with the writing level, because both come from the same work.",
} as const;

export const HUMANITIES: CompetencyFramework = {
  key: "humanities",
  label: "Reading and writing",
  // 2: dictated pieces are no longer conventions evidence, and a scan shared
  // between scholars is no one's evidence.
  // 3: critical thinking is scored (analysis, evaluation, inference), and both
  // prompts credit only thinking the child supplied.
  // Oral communication's suggestions needed no bump: filed Decibel meter
  // takes enter the evidence hash, so exactly the scholars who have them
  // re-score (competencyScoring.ts).
  // 4: each line of the placement ladder opens with the level it earns
  // ("5.0 = meets grade 4"). Bare grade labels left the model to add the
  // one itself. Fit verdicts are untouched; every placement re-runs.
  // 5: the writing traits' placement shows one example per grade
  // (convex/lib/writingExemplars.ts). Only those six re-place; every other
  // row is kept.
  version: 5,
  competencies: [
    {
      key: "reading_fluency",
      label: "Reading fluency",
      evidence: "teacher",
      scale: "three_step",
    },
    {
      key: "fluency_accuracy",
      label: "Accuracy",
      parent: "reading_fluency",
      evidence: "teacher",
      scale: "three_step",
      description: "Reads the words correctly.",
    },
    {
      key: "fluency_automaticity",
      label: "Automaticity",
      parent: "reading_fluency",
      evidence: "teacher",
      scale: "three_step",
      description: "Recognizes words without sounding them out.",
    },
    {
      key: "fluency_rate",
      label: "Rate",
      parent: "reading_fluency",
      evidence: "teacher",
      scale: "three_step",
      description: "Reads at a pace that suits the text.",
    },
    {
      key: "fluency_prosody",
      label: "Prosody",
      parent: "reading_fluency",
      evidence: "teacher",
      scale: "three_step",
      description: "Reads with phrasing and expression.",
    },
    {
      key: "reading_comprehension",
      label: "Reading comprehension",
      evidence: "answers",
      standards: "RL/RI 1–3 key ideas, 4–6 craft, 7–9 integration",
      descriptors: {
        0: "With prompting, answers questions about key details; retells a story.",
        1: "Asks and answers questions about key details; retells with the central message; describes characters, settings, events.",
        2: "Answers who/what/where/when/why/how; recounts stories and determines the central message; describes how characters respond to events.",
        3: "Refers explicitly to the text in answers; determines the central message and explains how key details convey it; describes characters' traits, motivations and feelings and how their actions contribute to events; distinguishes own point of view from the narrator's.",
        4: "Refers to details and examples when explaining what the text says and when drawing inferences; determines a theme from details; describes a character in depth drawing on specific details (thoughts, words, actions).",
        5: "Quotes accurately when explaining and drawing inferences; determines theme including how characters respond to challenges; compares and contrasts two characters; explains how the narrator's point of view influences events.",
        6: "Cites textual evidence to support analysis of what the text says explicitly and of inferences; how a theme is conveyed through particular details; how the plot unfolds and characters change.",
        7: "Cites several pieces of evidence; analyzes how elements interact (setting shapes characters); traces a theme's development over the course of the text.",
        8: "Cites the evidence that most strongly supports the analysis; analyzes how dialogue or incidents reveal character and provoke decisions.",
      },
    },
    {
      key: "writing",
      label: "Writing",
      evidence: "writing",
      rollupMin: 4,
    },
    {
      key: "ideas",
      label: "Ideas",
      parent: "writing",
      evidence: "writing",
      standards: "W.1–3 development, W.4 task and purpose",
      descriptors: {
        0: "Draws, dictates or writes to name a topic or tell a single event.",
        1: "Names a topic and supplies some facts, or an opinion with a reason; recounts two or more sequenced events with some detail.",
        2: "Introduces a topic and uses facts and definitions to develop points; an opinion with reasons; an event with details of actions, thoughts and feelings.",
        3: "Develops the topic with facts, definitions and details; narrative uses dialogue and descriptions of actions, thoughts and feelings.",
        4: "Develops the topic with facts, concrete details, quotations or examples; narrative uses concrete sensory details; an opinion supported by reasons with facts and details.",
        5: "Logically ordered reasons supported by facts; narrative uses pacing; quotes or paraphrases evidence from texts (W.9).",
        6: "A claim supported with clear reasons and relevant evidence from credible sources; a theme or central idea sustained.",
        7: "Acknowledges alternate or opposing claims; analyzes evidence rather than only citing it.",
        8: "Distinguishes the claim from opposing claims; evaluates evidence; develops ideas with nuance.",
      },
    },
    {
      key: "organization",
      label: "Organization",
      parent: "writing",
      evidence: "writing",
      standards: "W.1–3 structure, transitions and conclusions",
      descriptors: {
        0: "One idea or event, told in order.",
        1: "Events in order; some sense of closure.",
        2: "An introduction and a conclusion; linking words (because, and, also).",
        3: "Groups related information; linking words (also, another, more, but); temporal words; a concluding statement.",
        4: "Paragraphs and sections; transitions (for instance, in order to, in addition); a conclusion related to the information.",
        5: "Logically grouped information; transitions (in contrast, especially, consequently); a conclusion that follows from it.",
        6: "A clear organizing structure; transitions that clarify relationships; a formal concluding section.",
        7: "A logical, cohesive structure across the whole piece; transitions create cohesion.",
        8: "Structure fits the purpose; transitions show the relationships between claims, reasons and evidence.",
      },
    },
    {
      key: "voice",
      label: "Voice",
      parent: "writing",
      evidence: "writing",
      standards: "W.4, W.3 narrative technique",
      descriptors: {
        ...span(0, 1, "Writing sounds like the child; some feeling shows."),
        2: "Shows thoughts and feelings; speaks to a reader.",
        3: "A consistent personal tone; awareness of a reader.",
        4: "Voice suits the purpose (story vs. explanation).",
        5: "Engages the reader deliberately; adjusts tone to the audience.",
        ...span(
          6,
          8,
          "Maintains a formal style where needed; voice is controlled and suits the task, purpose and audience.",
        ),
      },
    },
    {
      key: "word_choice",
      label: "Word choice",
      parent: "writing",
      evidence: "writing",
      standards: "L.5–6, W.2d/W.3d",
      descriptors: {
        ...span(0, 1, "Everyday words; some descriptive words."),
        2: "Adjectives and adverbs chosen to describe; shades of meaning (L.2.5).",
        3: "Chooses words and phrases for effect (L.3.3a); temporal words.",
        4: "Precise words and phrases; concrete words and sensory details.",
        5: "Precise language and domain-specific vocabulary; figurative language (similes, metaphors).",
        ...span(
          6,
          8,
          "Precise, domain-specific vocabulary; attention to connotation; varied, purposeful word choice.",
        ),
      },
    },
    {
      key: "sentence_fluency",
      label: "Sentence fluency",
      parent: "writing",
      evidence: "writing",
      standards: "L.1 sentences, L.3",
      descriptors: {
        ...span(0, 1, "Simple sentences; some compound sentences (L.1.1j)."),
        2: "Simple and compound sentences, expanded and rearranged (L.2.1f).",
        3: "Simple, compound and complex sentences (L.3.1i).",
        4: "Complete sentences; fragments and run-ons corrected (L.4.1f).",
        5: "Expands, combines and reduces sentences for meaning, interest and style (L.5.3a).",
        6: "Varies sentence patterns for meaning, reader interest and style (L.6.3a).",
        7: "Uses phrases and clauses; simple, compound, complex and compound-complex sentences (L.7.1b).",
        8: "Active and passive voice and verb moods used for effect (L.8.1, L.8.3a).",
      },
    },
    {
      key: "conventions",
      label: "Conventions",
      parent: "writing",
      evidence: "writing",
      standards: "L.1–2",
      ownSpellingOnly: true,
      descriptors: {
        0: "Capitalizes the first word and I; ends with punctuation; spells simple words phonetically.",
        1: "Capitalizes dates and names; end punctuation; commas in dates and series; conventional spelling for common words.",
        2: "Capitalizes holidays, product names and places; apostrophes for contractions and possessives; commas in greetings; generalizes spelling patterns (cage → badge).",
        3: "Commas in addresses; quotation marks in dialogue; possessives; spelling patterns, high-frequency words and suffixes.",
        4: "Correct capitalization; commas and quotation marks for direct speech and quotations; a comma before a coordinating conjunction; spells grade-appropriate words correctly.",
        5: "Commas to separate introductory elements and to set off yes/no and tag questions; underlining or quotation marks for titles; spells grade-appropriate words.",
        6: "Punctuation for nonrestrictive elements; correct spelling.",
        7: "Commas between coordinate adjectives; correct spelling.",
        8: "Ellipsis and dash for a pause or omission; correct spelling.",
      },
    },
    {
      key: "oral_communication",
      label: "Oral communication",
      evidence: "teacher",
      scale: "three_step",
    },
    {
      key: "oral_clarity",
      label: "Clarity and organization",
      parent: "oral_communication",
      evidence: "teacher",
      scale: "three_step",
      description: "Says what they mean in an order a listener can follow: a point, ideas in sequence, an ending.",
      suggestedFrom: "decibel_meter",
    },
    {
      key: "oral_delivery",
      label: "Expression and delivery",
      parent: "oral_communication",
      evidence: "teacher",
      scale: "three_step",
      description: "Speaks at a pace the room can follow, with few fillers, and with a voice that carries the meaning.",
      suggestedFrom: "decibel_meter",
    },
    {
      key: "oral_listening",
      label: "Listening and responsiveness",
      parent: "oral_communication",
      evidence: "teacher",
      scale: "three_step",
      description: "Listens to others and answers their questions or builds on what they said.",
    },
    {
      key: "critical_thinking",
      label: "Critical thinking",
      evidence: "reasoning",
      rollupMin: 2,
      note: CRITICAL_THINKING_NOTE,
    },
    {
      key: "ct_analysis",
      label: "Analysis",
      parent: "critical_thinking",
      evidence: "reasoning",
      note: CRITICAL_THINKING_NOTE,
      standards: "RI/RL.3 relationships, RI.5 structure, RI.9 comparing texts, MP.2/MP.7 structure and patterns",
      descriptors: {
        0: "With prompting, names the parts of a thing and says how two things are the same or different.",
        1: "Identifies key details; compares two things on one feature; notices a simple repeating pattern.",
        2: "Describes how parts or steps connect (sequence, simple cause and effect, RI.2.3); notices which details matter for the question.",
        3: "Describes how events, ideas or steps relate, using cause-and-effect and sequence words (RI.3.3); compares the key points of two sources (RI.3.9); sets aside details that don't matter, with some help.",
        4: "Explains what happened and why, using specific information (RI.4.3); describes how a text or system is organized (RI.4.5); notices a pattern across several examples and states it as a rule.",
        5: "Explains how two or more ideas, events or variables interact (RI.5.3); compares several accounts of the same thing and notes how their points of view differ (RI.5.6); names an unstated assumption when prompted.",
        6: "Analyzes how a key idea is introduced, illustrated and developed (RI.6.3); separates relevant from irrelevant information without help; combines information from different sources or media (RI.6.7).",
        7: "Analyzes how people, events and ideas influence one another (RI.7.3); names unstated assumptions unprompted; compares how two sources shape the same information (RI.7.9).",
        8: "Draws connections and distinctions through comparisons, analogies and categories (RI.8.3); finds where conflicting sources disagree on fact and where on interpretation (RI.8.9).",
      },
    },
    {
      key: "ct_evaluation",
      label: "Evaluation",
      parent: "critical_thinking",
      evidence: "reasoning",
      note: CRITICAL_THINKING_NOTE,
      standards: "RI.8 evaluating arguments, SL.3 evaluating a speaker, W.8 credibility of sources",
      fitGuidance:
        "Fit only where a task asked the child to judge a claim, a source or an argument, or the child judged one unprompted. Explaining, answering or agreeing is not judging; without such a piece this is not elicited.",
      descriptors: {
        0: "With prompting, says whether they agree and why; identifies a reason someone gives (RI.K.8).",
        1: "Identifies the reasons an author or speaker gives to support a point (RI.1.8); tells real from make-believe.",
        2: "Describes how reasons support specific points (RI.2.8); notices when an answer or claim doesn't fit what they know.",
        3: "Describes the logical connection between ideas (RI.3.8); asks whether a claim makes sense; tells fact from opinion in simple cases.",
        4: "Explains how reasons and evidence support particular points (RI.4.8); tells fact from opinion; acknowledges that someone could see it differently.",
        5: "Explains which reasons and evidence support which points (RI.5.8); weighs two accounts of the same thing; considers another explanation when asked; asks where information came from.",
        6: "Traces and evaluates an argument, telling claims supported by reasons and evidence from claims that are not (RI.6.8, SL.6.3).",
        7: "Judges whether the reasoning is sound and the evidence relevant and sufficient (RI.7.8, SL.7.3); raises other possibilities and weaknesses unprompted.",
        8: "Traces and evaluates an argument and notices when irrelevant evidence is brought in (RI.8.8); judges the credibility and possible bias of sources (W.8.8).",
      },
    },
    {
      key: "ct_inference",
      label: "Inference and reasoning",
      parent: "critical_thinking",
      evidence: "reasoning",
      note: CRITICAL_THINKING_NOTE,
      standards: "RL/RI.1 inference from evidence, W.1 argument, MP.3 constructing arguments",
      descriptors: {
        0: "With prompting, predicts what happens next and gives a reason.",
        1: "Makes a simple prediction or inference from details or pictures, and gives a reason (\"because…\").",
        2: "Answers why and how questions with a reason drawn from the text, the data or experience (RI.2.1); explains how they solved something.",
        3: "Draws a conclusion and points explicitly to the evidence for it (RI.3.1); explains their reasoning step by step and why a strategy works (MP.3).",
        4: "Refers to details and examples when drawing inferences (RI.4.1); supports an opinion with reasons and facts (W.4.1); revises a guess when shown new information.",
        5: "Points to precise evidence for an inference (RL/RI.5.1); puts reasons in a logical order (W.5.1); tests a conjecture against an example or counterexample.",
        6: "Cites evidence for both what is stated and what is inferred (RI.6.1); builds a claim with clear reasons; critiques the reasoning of others (MP.3).",
        7: "Uses several pieces of evidence; acknowledges counterclaims (W.7.1); reasons through a chain of several steps and says when and why a conclusion changes.",
        8: "Chooses the evidence that most strongly supports a conclusion (RI.8.1); tells a claim apart from opposing claims (W.8.1); states the conditions or exceptions under which a conclusion holds.",
      },
    },
    {
      key: "research_inquiry",
      label: "Research and inquiry",
      evidence: "none_yet",
    },
  ],
};

/**
 * Science, in the six categories Carl proposed (Dec 2026), read
 * against NGSS. Content knowledge is not here: it is the count of NGSS
 * expectations shown (shared/scienceStanding.ts), so this framework holds the
 * other five. Scientific identity is a thread through all of them and stays in
 * teachers' notes, unscored.
 *
 * NGSS writes its practices (SEP) and crosscutting concepts (CCC) in bands
 * (K–2, 3–5, 6–8; NGSS Appendices F and G). Each ladder steps through its band
 * a grade at a time and ends the band on the band's own wording.
 *
 * Inquiry and investigation is scored too (version 2, Dec 10 2026; it was a
 * teacher's rating). The record shows the asking and planning, but rarely the
 * test a scholar ran with their hands, so its level tends to stop near the end
 * of grade 4; a teacher's override sets it where the room shows it to be. On
 * the 13 scholars it was tried on, 8 got a level, and Analysis scored the
 * same way matched the stored levels to within half a grade.
 */
export const SCIENCE: CompetencyFramework = {
  key: "science",
  label: "Science",
  version: 2,
  standardsName: "NGSS",
  evidenceScope: "science",
  competencies: [
    {
      key: "sci_analysis",
      label: "Analysis and scientific reasoning",
      evidence: "reasoning",
      standards:
        "NGSS practices: 4 analyzing and interpreting data, 5 using mathematics, 6 constructing explanations, 7 arguing from evidence",
      fitGuidance:
        "Fit where the child explained why something happens in nature, read a pattern in observations or data, or backed a science claim with evidence. Recalling a fact is not reasoning.",
      descriptors: {
        0: "With prompting, says what they noticed and compares it with what they expected; gives a \"because\" drawn from what they saw.",
        1: "Uses observations to describe a pattern and answer a question (SEP 4); makes a claim and points to an observation that supports it (SEP 7).",
        2: "Builds an evidence-based account of something they observed (SEP 6); compares a prediction with what happened (SEP 4); tells evidence that bears on the question from evidence that doesn't (SEP 7).",
        3: "Sorts observations or measurements into a simple table or graph to find a pattern (SEP 4); supports a claim with evidence, data or a model (SEP 7); explains with cause-and-effect words.",
        4: "Interprets data to make sense of a phenomenon, using logic and simple math (SEP 4, 5); says which evidence supports which point in an explanation (SEP 6).",
        5: "Explains an observed relationship from measurements, observations and patterns (SEP 6); weighs the evidence behind competing arguments; tells facts from reasoned judgment and speculation (SEP 7).",
        6: "Analyzes data as evidence for a phenomenon (SEP 4); explains with qualitative or quantitative relationships between variables (SEP 6); supports a claim with evidence and scientific reasoning (SEP 7).",
        7: "Tells causal from correlational relationships in data (SEP 4); builds an explanation from valid and reliable evidence, including their own investigations (SEP 6); critiques an argument by citing evidence.",
        8: "Considers the limits of data, such as measurement error (SEP 4); constructs, revises and uses explanations from scientific principles (SEP 6); compares two arguments and says whether they differ in evidence or in interpretation (SEP 7).",
      },
    },
    {
      key: "sci_systems",
      label: "Systems and connections",
      evidence: "reasoning",
      standards:
        "NGSS crosscutting concepts: patterns, cause and effect, scale, systems and models, energy and matter, structure and function, stability and change; practice 2 developing and using models",
      fitGuidance:
        "Fit where the child explained how parts affect each other, traced a cause to its effects, compared things across scales, or connected a science idea to another topic or field.",
      descriptors: {
        0: "With prompting, names the parts of an object or living thing and says what one part does; notices that some things stay the same and some change.",
        1: "Describes an object or organism by its parts and how they work together (CCC systems); says that events have causes (CCC cause and effect); compares bigger and smaller, faster and slower (CCC scale).",
        2: "Uses a drawing or model to show how parts relate (SEP 2); explains how the shape of something helps it do its job (CCC structure and function); notices changes can be fast or slow.",
        3: "Describes a system as related parts that together do what no single part can (CCC systems); uses a pattern of change to make a prediction (CCC patterns); names a cause and its effect.",
        4: "Describes a system by its parts and their interactions; uses cause and effect to explain a change (CCC cause and effect); uses a model to describe a phenomenon and names one of its limits (SEP 2).",
        5: "Tracks matter or energy into, out of and within a system (CCC energy and matter); relates the very small to the very large, or short times to long ones (CCC scale); connects an idea from one area of science to another.",
        6: "Models a system's inputs, processes and outputs, and how it sits inside larger systems (CCC systems); recognizes that a phenomenon can have more than one cause; relates a structure's function to its parts and materials.",
        7: "Tells causal from correlational relationships (CCC cause and effect); uses proportional relationships, such as speed as distance over time, to describe a system (CCC scale); explains how a small change in one part can cause a large change elsewhere.",
        8: "Develops or revises a model, including mechanisms that can't be seen, to predict what can be observed (SEP 2); explains stability as a balance of feedback (CCC stability and change); tracks the energy that drives matter's cycling in a system.",
      },
    },
    {
      key: "sci_inquiry",
      label: "Inquiry and investigation",
      evidence: "reasoning",
      standards: "NGSS practices: 1 asking questions and defining problems, 3 planning and carrying out investigations",
      fitGuidance:
        "Fit where the child asked a question that could be investigated, proposed or planned a way to test an idea, chose what to change, keep the same or measure, made a prediction they meant to test, or described running a test or experiment and what happened. A question asked only to get an answer from the tutor is not inquiry, and neither is explaining a result someone else found. Testing a rule about numbers is math unless the numbers describe something in the world.",
      descriptors: {
        0: "With prompting, asks a question about something they noticed and says how they could find out, such as looking closer or trying it.",
        1: "Asks questions from their own observations to find out more (SEP 1); with guidance, helps plan and do a simple investigation and says what happened (SEP 3).",
        2: "Asks a question an investigation could answer (SEP 1); plans and carries out a simple investigation to compare things, and predicts from what they have seen before (SEP 3).",
        3: "Asks what would happen if one thing were changed (SEP 1); with help, runs a test that changes one thing and keeps the rest the same (SEP 3).",
        4: "Tells a question that can be tested from one that can't (SEP 1); plans a fair test, naming what they will change, what they will keep the same and how they will measure (SEP 3).",
        5: "Asks questions that can be investigated and predicts a reasonable outcome from a pattern (SEP 1); plans and conducts a fair test with controlled variables and more than one trial, recording data that answers the question (SEP 3).",
        6: "Asks questions that come from careful observation, a model or an unexpected result (SEP 1); identifies the independent and dependent variables and the controls in an investigation (SEP 3).",
        7: "Asks how one variable depends on another and frames a hypothesis from observations and scientific ideas (SEP 1); decides how measurements will be recorded and how much data a claim needs (SEP 3).",
        8: "Asks questions that challenge the premise of an argument or the reading of a data set (SEP 1); plans an investigation with variables, controls, tools and enough data, then judges its accuracy and revises the design (SEP 3).",
      },
    },
    {
      key: "sci_communication",
      label: "Observation, research and communication",
      evidence: "reasoning",
      standards:
        "NGSS practice 8 obtaining, evaluating and communicating information; practice 3 making observations and measurements",
      fitGuidance:
        "Fit where the child described observations, gathered information from a text, video or other source, or explained a science idea for someone else. Hands-on observation a teacher saw is not in the work.",
      descriptors: {
        0: "With prompting, describes what they observed with their senses; shares it in words, a drawing or a few written words (SEP 8).",
        1: "Records observations in pictures or writing with some detail; finds information in a book, picture or video to answer a science question (SEP 8).",
        2: "Makes and records observations or simple measurements to compare things (SEP 3); uses images and text features to find information; communicates a science idea with drawings, writing or numbers that give detail (SEP 8).",
        3: "Records observations and measurements in standard units (SEP 3); reads a grade-level science text and states its main idea and the evidence for it (SEP 8); explains a science idea with a diagram or table.",
        4: "Combines information from a text with a table, diagram or chart (SEP 8); takes accurate notes from more than one source; explains a phenomenon in writing a classmate could follow.",
        5: "Obtains and combines information from several reliable sources to explain a phenomenon (SEP 8); communicates scientific information in writing or speech with tables, diagrams or charts, using science words correctly.",
        6: "Critically reads an adapted scientific text for its central idea and the evidence behind it (SEP 8); reports findings in organized writing with precise vocabulary.",
        7: "Integrates written information with data and visual displays to clarify a claim (SEP 8); asks where information came from and whether the source is credible.",
        8: "Gathers and synthesizes information from several sources, judging each for credibility, accuracy and possible bias (SEP 8); writes or presents a clear scientific explanation for a reader outside the class.",
      },
    },
    {
      key: "sci_application",
      label: "Application and transfer",
      evidence: "reasoning",
      standards:
        "NGSS practice 6 explaining real-world phenomena and designing solutions, practice 1 defining problems, engineering design (ETS1)",
      fitGuidance:
        "Fit where the child used a science idea somewhere the lesson didn't teach it: a new example, a real-world problem, a design, or a prediction about something they hadn't seen. Repeating the lesson's own example is not transfer.",
      descriptors: {
        0: "With prompting, uses something they learned to explain a new but familiar thing, such as why a ball rolls down a slope.",
        1: "Applies a science idea to a second example; designs or builds something simple that solves a problem, drawing on what they know.",
        2: "Uses an idea from one situation to predict what happens in a similar one; compares two solutions to a simple problem and says which works better and why (K-2-ETS1).",
        3: "Applies a science idea to a real-world problem; comes up with more than one solution and compares them against what the problem needs (3-5-ETS1).",
        4: "Uses evidence to support a design solution (SEP 6); predicts what happens when one variable changes in a situation not taught directly.",
        5: "Carries an idea from one context to another, such as from a classroom model to a natural system; defines a design problem with criteria and constraints (SEP 1).",
        6: "Applies scientific ideas and evidence to explain a real-world event not covered in class (SEP 6); uses a model to predict what happens in a new setting.",
        7: "Designs and judges a solution against precise criteria and constraints (MS-ETS1); applies an idea from one field of science to a problem in another.",
        8: "Uses scientific principles to construct, revise and apply explanations of real-world phenomena (SEP 6); weighs trade-offs between solutions and their effects on people and the environment.",
      },
    },
  ],
};

/** Every framework, by key. Add a new framework here and nowhere else. */
export const COMPETENCY_FRAMEWORKS: Readonly<Record<string, CompetencyFramework>> = {
  [HUMANITIES.key]: HUMANITIES,
  [SCIENCE.key]: SCIENCE,
};

/** The framework for `key`, or throws a plain error for an unknown one. */
export function frameworkFor(key: string): CompetencyFramework {
  const framework = COMPETENCY_FRAMEWORKS[key];
  if (!framework) throw new Error(`Unknown competency framework: ${key}`);
  return framework;
}

/** Keys of the competencies that roll up into `key`. */
export function childrenOf(
  framework: CompetencyFramework,
  key: string,
): Competency[] {
  return framework.competencies.filter((c) => c.parent === key);
}

/** A competency a model places: it has descriptors and evidence to read. */
export function isModelScored(competency: Competency): boolean {
  return (
    competency.evidence !== "none_yet" &&
    competency.evidence !== "teacher" &&
    competency.descriptors !== undefined
  );
}

/** A competency a teacher rates by hand on the three-step scale. */
export function isTeacherRated(competency: Pick<Competency, "evidence">): boolean {
  return competency.evidence === "teacher";
}

/** The competency `key` in `framework`, or undefined. */
export function competencyFor(framework: CompetencyFramework, key: string): Competency | undefined {
  return framework.competencies.find((c) => c.key === key);
}

/** A suggestion needs at least this many filed Decibel meter takes. */
export const MIN_SUGGESTION_TAKES = 2;

/** The teacher-rated parts the scorer suggests a rating for, in framework order. */
export function suggestedCompetencies(framework: CompetencyFramework): Competency[] {
  return framework.competencies.filter((c) => isTeacherRated(c) && c.suggestedFrom !== undefined);
}

/** The model-scored competencies, in framework order. */
export function scoredCompetencies(framework: CompetencyFramework): Competency[] {
  return framework.competencies.filter(isModelScored);
}
