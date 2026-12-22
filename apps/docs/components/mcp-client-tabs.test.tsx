// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Tab } from "fumadocs-ui/components/tabs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocsTabs } from "@/components/docs-tabs";
import { LOCALES } from "@/lib/locales";

const GROUP = join(import.meta.dirname, "../content/docs/(agents)");

const pages = readdirSync(GROUP)
  .filter((file) => /^connect-an-mcp-client(\.[A-Za-z-]+)?\.mdx$/.test(file))
  .map((file) => ({ file, source: readFileSync(join(GROUP, file), "utf8") }));

function tabItems(source: string): string[] {
  const list = /<Tabs items=\{\[([^\]]*)\]\}>/.exec(source)?.[1] ?? "";
  return Array.from(list.matchAll(/"([^"]+)"/g), (match) => match[1] ?? "");
}

const ENGLISH_ITEMS = tabItems(
  pages.find((page) => page.file === "connect-an-mcp-client.mdx")?.source ?? "",
);

function renderTabs(keepMounted: boolean): Document {
  const items = ENGLISH_ITEMS;
  const markup = renderToStaticMarkup(
    <DocsTabs items={items}>
      {items.map((item) => (
        <Tab key={item} value={item} keepMounted={keepMounted}>
          <p>{`install ${item}`}</p>
        </Tab>
      ))}
    </DocsTabs>,
  );
  return new DOMParser().parseFromString(markup, "text/html");
}

describe("the connect-an-mcp-client tabs", () => {
  it("covers the page in every locale", () => {
    expect(pages).toHaveLength(LOCALES.length);
  });

  it.each(pages)(
    "marks every tab of $file keepMounted and uses no Radix-only prop",
    ({ source }) => {
      const items = tabItems(source);
      const tabs = Array.from(source.matchAll(/<Tab value="([^"]+)"([^>]*)>/g));
      expect(items.length).toBeGreaterThan(1);
      expect(tabs.map((tab) => tab[1])).toEqual(items);
      for (const tab of tabs) expect(tab[2]?.trim()).toBe("keepMounted");
      expect(source).not.toContain("forceMount");
      expect(source).not.toMatch(/<Accordions\s+type=/);
    },
  );

  it("keeps every inactive install panel in the DOM, hidden, with its commands", () => {
    const doc = renderTabs(true);
    const items = ENGLISH_ITEMS;
    const panels = doc.querySelectorAll('[role="tabpanel"]');
    expect(panels).toHaveLength(items.length);
    for (const item of items) expect(doc.body.textContent).toContain(`install ${item}`);
    const hidden = Array.from(panels).filter((panel) => panel.hasAttribute("hidden"));
    expect(hidden).toHaveLength(items.length - 1);
  });

  it("would drop the inactive panels without keepMounted, which is what the prop prevents", () => {
    const doc = renderTabs(false);
    expect(doc.querySelectorAll('[role="tabpanel"]')).toHaveLength(1);
  });

  it("marks the active trigger with the attribute revealActiveTab reads, inside a direct tablist child", () => {
    const doc = renderTabs(true);
    const root = doc.body.firstElementChild;
    const list = root?.querySelector(':scope > [role="tablist"]');
    expect(list?.querySelector('[role="tab"][data-active]')?.textContent).toBe(ENGLISH_ITEMS[0]);
    expect(list?.querySelector('[role="tab"][data-state]')).toBeNull();
  });
});
