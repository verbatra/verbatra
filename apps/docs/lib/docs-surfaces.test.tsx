// @vitest-environment jsdom

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { Popover, PopoverContent, PopoverTrigger } from "fumadocs-ui/components/ui/popover";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { docsStylesheetRules, type StyleRule } from "@/lib/stylesheet-rules";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rules = docsStylesheetRules();

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function matching(element: Element, property: string): StyleRule[] {
  return rules.filter((rule) => {
    if (rule.media !== "" || !(property in rule.declarations)) return false;
    if (/::?(before|after|highlight)/.test(rule.selector)) return false;
    try {
      return element.matches(rule.selector);
    } catch {
      return false;
    }
  });
}

async function openPopover(): Promise<Element> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <Popover defaultOpen>
        <PopoverTrigger>menu</PopoverTrigger>
        <PopoverContent>items</PopoverContent>
      </Popover>,
    );
  });
  const popup = document.querySelector('[data-base-ui-portal] [role="dialog"]');
  if (!popup) throw new Error("the popover did not render its popup");
  return popup;
}

describe("popover surface", () => {
  it("renders the Fumadocs 17 popup in a Base UI portal, not a Radix popper wrapper", async () => {
    await openPopover();
    expect(document.querySelector("[data-radix-popper-content-wrapper]")).toBeNull();
    expect(document.querySelector("body > [data-base-ui-portal]")).not.toBeNull();
  });

  it("paints the popup opaque on the raised surface with no backdrop blur, as the language and page-actions menus need", async () => {
    const popup = await openPopover();
    expect(matching(popup, "background").map((rule) => rule.declarations.background)).toContain(
      "var(--surface-raised)",
    );
    expect(
      matching(popup, "backdrop-filter").map((rule) => rule.declarations["backdrop-filter"]),
    ).toContain("none");
  });

  it("leaves no rule that targets a Radix popper wrapper", () => {
    expect(rules.filter((rule) => rule.selector.includes("data-radix-popper"))).toEqual([]);
  });
});

describe("sidebar scrollbar", () => {
  function scrollbar(sidebar: string, scrolling: boolean): Element {
    const doc = new DOMParser().parseFromString(
      `<aside id="${sidebar}"><div role="presentation"><div data-id="base-ui-_r_1_-viewport"></div><div data-id="base-ui-_r_1_-scrollbar" data-orientation="vertical"${scrolling ? " data-scrolling" : ""}><div data-orientation="vertical"></div></div></div></aside>`,
      "text/html",
    );
    const found = doc.querySelector('[data-id$="-scrollbar"]');
    if (!found) throw new Error("fixture lost the scrollbar");
    return found;
  }

  it("names the attribute Base UI sets on a scrolling scroll bar in the rule it keys on", () => {
    const fumadocs = realpathSync(join(process.cwd(), "node_modules/fumadocs-ui"));
    const attributes = readFileSync(
      join(
        dirname(fumadocs),
        "@base-ui/react/scroll-area/scrollbar/ScrollAreaScrollbarDataAttributes.js",
      ),
      "utf8",
    );
    expect(attributes).toContain("scrolling = exports.scrolling = 'data-scrolling'");
  });

  it.each(["nd-sidebar", "nd-sidebar-mobile"])(
    "keeps the bar of #%s invisible until the list scrolls, the way Fumadocs 16 drew it, not on hover",
    (id) => {
      const idle = scrollbar(id, false);
      expect(matching(idle, "opacity").map((rule) => rule.declarations.opacity)).toEqual(["0"]);
      expect(
        matching(idle, "pointer-events").map((rule) => rule.declarations["pointer-events"]),
      ).toEqual(["none"]);
      expect(matching(idle, "display")).toEqual([]);
    },
  );

  it.each(["nd-sidebar", "nd-sidebar-mobile"])(
    "shows the bar of #%s, grabbable, while it scrolls",
    (id) => {
      const busy = scrollbar(id, true);
      expect(matching(busy, "opacity").at(-1)?.declarations.opacity).toBe("1");
      expect(matching(busy, "pointer-events").at(-1)?.declarations["pointer-events"]).toBe("auto");
    },
  );

  it("leaves the viewport itself unstyled, so wheel, touch and keyboard scrolling stay native", () => {
    const viewport = scrollbar("nd-sidebar", false).parentElement?.querySelector(
      '[data-id$="-viewport"]',
    );
    expect(matching(viewport as Element, "display")).toEqual([]);
    expect(matching(viewport as Element, "overflow")).toEqual([]);
  });
});
