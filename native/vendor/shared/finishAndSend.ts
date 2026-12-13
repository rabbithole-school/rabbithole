// Handing in work on an activity with no rubric (deliverable mode "none").
//
// With a rubric, the button under the work says "Check my work": press it as
// often as you like, the tutor grades, and the activity finishes only on a
// full grade. Without one there is nothing to grade, so the same press
// finishes the activity at once. The two share a slot and an affordance but
// differ in the one way that matters, reversibility, so the no-rubric action
// says what it does and asks first. (2026-11-04: a scholar pressed "Send it"
// on an app that had never loaded and the activity marked itself done.)
//
// One source for web and native, so the label and the question match
// byte for byte.

export const FINISH_AND_SEND_LABEL = "Finish and send";
export const FINISH_AND_SEND_ACCESSIBILITY_LABEL = "Finish and send this work";

export const FINISH_AND_SEND_CONFIRM = {
  title: "Finish this activity?",
  body: "Your work goes to your teacher and the activity is marked done.",
  cancel: "Not yet",
  confirm: "Finish",
} as const;

// An app the scholar builds goes to the teacher as a snapshot, and building
// goes on: sending changes no rules (Andy, 2026-11-23). The web Workshop's
// button and the BunnyPad builder's Send to teacher pill both use these.
export const SEND_APP_LABEL = "Send to teacher";

export const SEND_APP_CONFIRM = {
  title: "Send to your teacher",
  body: "Your teacher gets a copy of your app as it is right now. You can keep building after.",
  cancel: "Cancel",
  confirm: "Send",
} as const;

// What the scholar sees once a send lands: a receipt that the copy reached
// the teacher, and that building goes on. A later send is a newer copy and
// says the same. The web Workshop shows it as a toast; the BunnyPad builder
// shows it in the same pop-up, and its pill then reads "Sent" until the app
// changes (the teacher's copy is then older, so the pill offers a send again).
export const SEND_APP_SENT = {
  title: "Sent to your teacher",
  body: "Your teacher has a copy of your app as it is now. You can keep building.",
  pill: "Sent",
  close: "OK",
} as const;

export const SEND_APP_FAILED = "Couldn’t send. Try again.";
