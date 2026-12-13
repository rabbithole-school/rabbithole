// A small FICTIONAL school for the harness: one teacher, ten scholars in two
// groups, and a handful of units. Every name is made up. The fake ctx serves
// these to the assistant's read-only lookups (list_scholars, list_units, …)
// and adds whatever the assistant creates, so a later read sees it.

export const TEACHER = {
  _id: "users_teacher01",
  role: "teacher",
  name: "Leilani Ortiz",
  email: "teacher@example.test",
  username: "lortiz",
};

export const INSTITUTION_ID = "institutions_primary01";

const SCHOLAR_NAMES = [
  ["Juniper Hale", "otters"],
  ["Tavi Okoro", "otters"],
  ["Wren Castillo", "otters"],
  ["Bodhi Lindqvist", "otters"],
  ["Ines Varga", "otters"],
  ["Ezra Mbeki", "herons"],
  ["Noor Haddad", "herons"],
  ["Pax Delgado", "herons"],
  ["Sunny Takeda", "herons"],
  ["Rafe Kowalczyk", "herons"],
];

export function makeWorld() {
  const scholars = SCHOLAR_NAMES.map(([name], i) => ({
    id: `users_scholar${String(i + 1).padStart(2, "0")}`,
    name,
    username: name.split(" ")[0].toLowerCase(),
    grade: i < 5 ? "3" : "5",
    sessionCount: 12 + i,
  }));
  const groups = [
    { id: "scholarGroups_otters", name: "Otters" },
    { id: "scholarGroups_herons", name: "Herons" },
  ].map((g) => ({
    ...g,
    members: SCHOLAR_NAMES.map(([name, grp], i) => ({ name, grp, id: scholars[i].id }))
      .filter((m) => m.grp === g.name.toLowerCase())
      .map(({ id, name }) => ({ id, name })),
  }));

  const unit = (id, title, description, subject, lessons) => ({
    id,
    title,
    description,
    subject,
    isActive: true,
    isQuest: false,
    unpublished: false,
    targetBloomLevel: null,
    personaTitle: null,
    perspectiveTitle: null,
    processTitle: null,
    lessons: lessons.map(([lid, ltitle, acts = []], order) => ({
      id: lid,
      title: ltitle,
      order,
      activities: acts.map(([aid, atitle, kind], o) => ({ id: aid, title: atitle, kind, order: o })),
    })),
  });

  const units = [
    unit("units_tide", "Tide Pools", "How the plants and animals of our rocky shore depend on each other and on the tides.", "Science", [
      ["lessons_tide1", "Who lives in a tide pool", [["activities_tide1a", "Tide pool field notes", "offline"]]],
      ["lessons_tide2", "Food webs on the shore"],
    ]),
    unit("units_medieval", "Medieval Life", "Castles, villages and how people lived and defended their towns in medieval Europe.", "Social Studies", [
      ["lessons_med1", "Castles and the people inside them", [["activities_med1a", "Castle tour discussion", "online"]]],
    ]),
    unit("units_motion", "Forces and Motion", "Pushes, pulls, gravity and how things move.", "Science", [
      ["lessons_mot1", "Falling things"],
    ]),
    unit("units_land", "Shaping the Land", "Weathering, erosion and deposition: how water, wind and ice change the land.", "Science", [
      ["lessons_land1", "Water moves the land"],
    ]),
    unit("units_egypt", "Ancient Egypt", "The Nile, the pharaohs, daily life and why Egypt grew where it did.", "Social Studies", [
      ["lessons_egy1", "Life along the Nile"],
    ]),
    unit("units_space", "Earth, Moon and Sun", "Day and night, seasons and the phases of the moon.", "Science", [
      ["lessons_space1", "Why the moon changes shape"],
    ]),
    unit("units_farm", "Growing Towns", "How farming let people settle down and how towns grew around farms, rivers and markets.", "Social Studies", [
      ["lessons_farm1", "From farm to town"],
    ]),
  ];
  return { scholars, groups, units, created: { units: [], lessons: [], activities: [], apps: [] } };
}
