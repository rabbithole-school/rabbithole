import { describe, expect, it, vi } from "vitest";

const state: unknown[] = [];
let stateIndex = 0;
const signIn = vi.fn();

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: vi.fn(),
    useRef: <T,>(initialValue: T) => ({ current: initialValue }),
    useState: <T,>(initialValue: T) => {
      const index = stateIndex++;
      state[index] ??= initialValue;
      return [state[index] as T, (value: T) => { state[index] = value; }] as const;
    },
  };
});

vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signIn }) }));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isAuthenticated: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: null, isLoading: false }) }));
vi.mock("@/convex/_generated/api", () => ({ api: { passkeys: { startAuthentication: "startAuthentication" } } }));
vi.mock("@/lib/passkeyClient", () => ({
  browserSupportsWebAuthn: () => true,
  isPasskeyCancellation: () => false,
  relatedOriginPasskeyFallbackUrl: () => null,
  runPasskeySignIn: vi.fn(),
}));
vi.mock("@/lib/native", () => ({ useDarkShellChrome: vi.fn(), useIsIPad: () => false }));
vi.mock("@/components/PasskeyRelatedOriginFallback", () => ({
  PasskeyRelatedOriginFallback: () => null,
}));

import { AuthCard, brandedLinkSentMessage, safeNextPath } from "./AuthForm";

function render() {
  stateIndex = 0;
  return AuthCard({ mode: "signUp" });
}

function findByPlaceholder(node: unknown, placeholder: string): { props: Record<string, unknown> } {
  if (!node || typeof node !== "object") throw new Error(`No input with ${placeholder}`);
  const element = node as { props?: Record<string, unknown> };
  if (element.props?.placeholder === placeholder) return element as { props: Record<string, unknown> };
  const children = element.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    try {
      return findByPlaceholder(child, placeholder);
    } catch {
      // Keep searching sibling branches.
    }
  }
  throw new Error(`No input with ${placeholder}`);
}

function findButton(node: unknown): { props: Record<string, unknown> } {
  if (!node || typeof node !== "object") throw new Error("No button");
  const element = node as { props?: Record<string, unknown> };
  if (element.props?.onClick) return element as { props: Record<string, unknown> };
  const children = element.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    try {
      return findButton(child);
    } catch {
      // Keep searching sibling branches.
    }
  }
  throw new Error("No button");
}

function textContent(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const children = (node as { props?: { children?: unknown } }).props?.children;
  return (Array.isArray(children) ? children : [children]).map(textContent).join("");
}

describe("AuthCard sign-up", () => {
  it("shows the invite-only message without making an auth backend call", async () => {
    state.length = 0;
    signIn.mockReset();

    let tree = render();
    (findByPlaceholder(tree, "Choose a username").props.onChange as (event: unknown) => void)({
      target: { value: "new-scholar" },
    });
    tree = render();
    (findByPlaceholder(tree, "Choose a password").props.onChange as (event: unknown) => void)({
      target: { value: "password" },
    });
    tree = render();

    await (findButton(tree).props.onClick as () => Promise<void>)();
    tree = render();

    expect(signIn).not.toHaveBeenCalled();
    expect(textContent(tree)).toContain(
      "Rabbithole is invite-only — open the invite link you were sent to join.",
    );
  });
});

describe("safeNextPath", () => {
  const origin = "https://app.example.test";
  it("keeps a same-origin path with its query and hash", () => {
    expect(safeNextPath("/oauth/authorize?x=1#y", origin)).toBe("/oauth/authorize?x=1#y");
  });
  it.each([
    "/\\evil.example",
    "/\\/evil.example",
    "/\t/evil.example",
    "//evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    "evil.example",
    "",
  ])("falls back for %j", (next) => {
    expect(safeNextPath(next, origin, "/home")).toBe("/home");
  });
  it("falls back when there is no next", () => {
    expect(safeNextPath(null, origin)).toBe("/");
  });
});

describe("brandedLinkSentMessage", () => {
  it("names where to write when a family is on file without a sign-in", () => {
    const message = brandedLinkSentMessage({ helpEmail: "admissions@example.test" });
    expect(message).toContain("If we have a sign-in for that email");
    expect(message).toContain("write to admissions@example.test");
  });

  it("says only that a link is coming when the brand names no one", () => {
    expect(brandedLinkSentMessage({})).not.toContain("write to");
  });
});
