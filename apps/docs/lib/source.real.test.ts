import { describe, expect, it } from "vitest";
import { readIntroducedIn } from "@/lib/introduced-in";
import { source } from "@/lib/source";

describe("the real docs source, compiled through the fumadocs-mdx macro", () => {
  const page = source.getPage(["cli", "mcp"], "en");

  it("resolves a page with a compiled MDX body", () => {
    expect(page?.url).toBe("/docs/cli/mcp");
    expect(typeof page?.data.body).toBe("function");
  });

  it("returns the processed markdown of the page", async () => {
    const markdown = await page?.data.getText("processed");
    expect(markdown).toContain("## Synopsis");
    expect(markdown).toContain("verbatra mcp [flags]");
  });

  it("exports the version of a page-level badge as introducedIn", () => {
    const data: object | undefined = page?.data;
    const exported = data !== undefined && "_exports" in data ? data._exports : undefined;
    expect(readIntroducedIn(exported)).toEqual({ version: "0.2.0", pkg: "@verbatra/mcp" });
  });

  it("serves a translated page of the same slug", () => {
    expect(source.getPage(["cli", "mcp"], "de")?.url).toBe("/de/docs/cli/mcp");
  });
});
