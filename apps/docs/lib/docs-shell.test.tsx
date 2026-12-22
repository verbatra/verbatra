// @vitest-environment jsdom

import { FrameworkProvider } from "fumadocs-core/framework";
import { Callout } from "fumadocs-ui/components/callout";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { withGroupLabels } from "@/lib/docs-group-labels";
import { docsStylesheetRules, type StyleRule } from "@/lib/stylesheet-rules";

const rules = docsStylesheetRules();

function parse(markup: string): Document {
  return new DOMParser().parseFromString(markup, "text/html");
}

function matching(element: Element | null, property: string, media = ""): StyleRule[] {
  if (!element) throw new Error("element not found");
  return rules.filter((rule) => {
    if (rule.media !== media || !(property in rule.declarations)) return false;
    if (/::?(before|after|highlight)/.test(rule.selector)) return false;
    try {
      return element.matches(rule.selector);
    } catch {
      return false;
    }
  });
}

const sidebarTree = withGroupLabels({
  name: "Documentation",
  children: [
    { type: "page", name: "Introduction", url: "/docs" },
    {
      type: "folder",
      name: "Guides",
      defaultOpen: true,
      children: [
        { type: "separator", name: "Automate" },
        { type: "page", name: "A", url: "/docs/a" },
        {
          type: "folder",
          name: "Plain",
          defaultOpen: true,
          children: [{ type: "page", name: "X", url: "/x" }],
        },
      ],
    },
    {
      type: "folder",
      name: "Closed",
      defaultOpen: false,
      children: [{ type: "page", name: "B", url: "/docs/b" }],
    },
  ],
});

function renderSidebar(): Document {
  return parse(
    renderToStaticMarkup(
      <FrameworkProvider
        Link={(props) => <a {...props} />}
        useRouter={() => ({ push: () => undefined, refresh: () => undefined })}
        useParams={() => ({})}
        usePathname={() => "/docs/a"}
      >
        <DocsLayout tree={sidebarTree} tabs={false} nav={{ enabled: false }}>
          page
        </DocsLayout>
      </FrameworkProvider>,
    ),
  );
}

function elementWith(doc: Document, selector: string): Element {
  const found = doc.querySelector(selector);
  if (!found) throw new Error(`no element for ${selector}`);
  return found;
}

describe("sidebar rules", () => {
  const doc = renderSidebar();
  const labelled = (name: string): Element => {
    const label = [...doc.querySelectorAll(".vk-label")].find((node) => node.textContent === name);
    const group = label?.parentElement?.parentElement;
    if (!group) throw new Error(`no labelled group ${name}`);
    return group;
  };
  const guides = labelled("Guides");
  const closed = labelled("Closed");
  const rail = guides.lastElementChild;
  const plain = [...doc.querySelectorAll("button")].find(
    (button) => button.textContent === "Plain",
  )?.parentElement;
  if (!rail || !plain) throw new Error("sidebar fixture lost a folder");
  const plainPanel = plain.lastElementChild;
  const item = elementWith(doc, 'a[href="/docs/a"]');
  const top = elementWith(doc, 'a[href="/docs"]');

  it("renders the folders with the Base UI state attributes the rail rules read, not data-state", () => {
    expect(guides.hasAttribute("data-open")).toBe(true);
    expect(closed.hasAttribute("data-closed")).toBe(true);
    expect(rail.hasAttribute("data-open")).toBe(true);
    expect(doc.querySelector("aside#nd-sidebar [data-state]")).toBeNull();
  });

  it("starts a rail item one step in, and a top-level link at the single left edge", () => {
    const railPadding = matching(item, "padding-inline-start");
    expect(railPadding.map((rule) => rule.declarations["padding-inline-start"])).toContain(
      "1rem !important",
    );
    const topPadding = matching(top, "padding-inline-start");
    expect(topPadding.map((rule) => rule.declarations["padding-inline-start"])).toEqual([
      "0 !important",
    ]);
  });

  it("draws the rail only inside a group that has a label, never inside any other collapsible", () => {
    const railRules = rules.filter((rule) => rule.selector.includes("> div[data-open]::before"));
    expect(railRules.length).toBeGreaterThan(0);
    expect(
      rules.some((rule) => rule.selector.includes("> div[data-closed]::before")),
      "a closed labelled group draws the rail too",
    ).toBe(true);
    for (const rule of railRules) {
      const base = rule.selector.replaceAll("::before", "");
      expect(rail.matches(base), rule.selector).toBe(true);
      expect(plainPanel?.matches(base), rule.selector).toBe(false);
    }
  });

  it("spaces an open and a closed labelled group alike", () => {
    for (const group of [guides, closed]) {
      expect(
        matching(group, "margin-bottom").map((rule) => rule.declarations["margin-bottom"]),
      ).toContain("1.5rem");
    }
    expect(
      matching(plain, "margin-bottom").map((rule) => rule.declarations["margin-bottom"]),
    ).not.toContain("1.5rem");
  });

  it("indents a sub-group label with the rail items and leaves group labels at the rail edge", () => {
    const sub = elementWith(doc, ".vk-sidebar-group").parentElement;
    expect(
      matching(sub, "padding-inline-start").map(
        (rule) => rule.declarations["padding-inline-start"],
      ),
    ).toEqual(["1rem !important"]);
    expect(
      matching(elementWith(doc, "button:has(> .vk-label)"), "padding-inline-start").map(
        (rule) => rule.declarations["padding-inline-start"],
      ),
    ).toEqual(["0 !important"]);
  });

  it("pads the viewport that holds the groups and nothing else", () => {
    const viewport = elementWith(doc, '[data-id$="-viewport"]');
    const padded = (element: Element | null) =>
      matching(element, "padding").some(
        (rule) => rule.declarations.padding === "1.25rem 1rem 3rem 1.5rem",
      );
    expect(padded(viewport)).toBe(true);
    expect(padded(rail)).toBe(false);
    expect(padded(elementWith(doc, "aside"))).toBe(false);
  });

  it("insets the focus ring of its links so a scroll container never clips it", () => {
    item.setAttribute("tabindex", "0");
    expect(
      rules.some(
        (rule) =>
          rule.declarations["outline-offset"] === "-2px" &&
          rule.selector.includes("#nd-sidebar") &&
          rule.selector.endsWith(":focus-visible"),
      ),
    ).toBe(true);
  });
});

describe("callout rules", () => {
  const doc = parse(
    renderToStaticMarkup(
      <Callout className="vk-callout" title="Lead">
        Body
      </Callout>,
    ),
  );

  it("hides the bar element and the icon of a Fumadocs callout", () => {
    const hidden = [doc.querySelector('[role="none"]'), doc.querySelector("svg")];
    for (const element of hidden) {
      expect(matching(element, "display").map((rule) => rule.declarations.display)).toContain(
        "none",
      );
    }
  });

  it("does not hide the icon of a Fumadocs callout that lacks the callout class", () => {
    const bare = parse(renderToStaticMarkup(<Callout title="Lead">Body</Callout>));
    expect(matching(bare.querySelector("svg"), "display")).toEqual([]);
  });
});

describe("code block rules", () => {
  const titled = parse(
    renderToStaticMarkup(
      <CodeBlock className="shiki" title="verbatra.config.ts" icon="<svg></svg>">
        <Pre>code</Pre>
      </CodeBlock>,
    ),
  );
  const bare = parse(
    renderToStaticMarkup(
      <CodeBlock className="shiki">
        <Pre>code</Pre>
      </CodeBlock>,
    ),
  );

  it("hides the language icon of a titled block and styles its filename in mono", () => {
    const bar = titled.querySelector("figcaption")?.parentElement ?? null;
    const icon = bar?.firstElementChild ?? null;
    expect(matching(icon, "display").map((rule) => rule.declarations.display)).toContain("none");
    expect(
      matching(titled.querySelector("figcaption"), "font-family").map(
        (rule) => rule.declarations["font-family"],
      ),
    ).toContain("var(--font-mono)");
  });

  it("leaves the first child of an untitled block alone", () => {
    const first = bare.querySelector("figure")?.firstElementChild ?? null;
    expect(
      matching(first, "display").filter((rule) => rule.declarations.display === "none"),
    ).toEqual([]);
  });
});

describe("search dialog rules", () => {
  const dialog = parse(
    '<div role="dialog"><input role="combobox"><div role="listbox"><div role="option" aria-selected="true">r</div></div></div>',
  );
  const foreign = parse(
    '<div role="dialog"><div role="listbox"><div role="option" aria-selected="true">r</div></div></div>',
  );

  it("fills the active result of the search dialog", () => {
    const option = dialog.querySelector('[role="option"]');
    expect(matching(option, "background").map((rule) => rule.declarations.background)).toContain(
      "var(--accent-fill)",
    );
  });

  it("leaves a listbox in any other dialog unstyled", () => {
    const option = foreign.querySelector('[role="option"]');
    expect(matching(option, "background")).toEqual([]);
    expect(matching(option, "border-radius")).toEqual([]);
  });
});

describe("shell breakpoints", () => {
  const find = (selector: string, media: string) =>
    rules.find((rule) => rule.selector === selector && rule.media === media)?.declarations;

  it("opens the sidebar on a phone as a full-width sheet under the header and the breadcrumb bar", () => {
    const sheet = find("#nd-sidebar-mobile", "@media (width < 48rem)");
    expect(sheet?.["inset-block"]).toBe("calc(var(--header-height) + var(--crumb-height)) 0");
    expect(sheet?.width).toBe("100%");
    expect(
      find('#nd-sidebar-mobile[data-state="closed"]', "@media (width < 48rem)")?.animation,
    ).toBe("vk-sheet-out 1ms forwards");
    expect(
      find('#nd-sidebar-mobile[data-state="closed"]', "@media (prefers-reduced-motion: reduce)"),
    ).toBeUndefined();
    expect(
      find('#nd-sidebar-mobile[data-state="open"]', "@media (prefers-reduced-motion: reduce)")
        ?.animation,
    ).toBe("none");
  });

  it("hides the breadcrumb bar from the width where the sidebar stays on screen", () => {
    expect(find(".vk-crumb-bar", "@media (min-width: 48rem)")?.display).toBe("none");
  });

  it("shortens every Fumadocs animation to one frame under reduced motion, since the drawer hides itself on animationend", () => {
    expect(
      find('[class*="animate-fd-"]', "@media (prefers-reduced-motion: reduce)")?.[
        "animation-duration"
      ],
    ).toBe("1ms");
  });

  it("keeps the header below the search dialog and raises it only while the sheet is open", () => {
    expect(find('#nd-subnav[data-sheet-open="true"]', "")?.["z-index"]).toBe("50");
  });

  it("holds the page actions at 32px on desktop only, so the phone keeps its 44px target", () => {
    expect(find(".vk-page-actions button", "@media (min-width: 48rem)")?.["min-height"]).toBe(
      "2rem",
    );
    expect(find(".vk-page-actions button", "")?.["min-height"]).toBeUndefined();
  });
});
