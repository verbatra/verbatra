import { join } from "node:path";
import { defineConfig } from "fumadocs-mdx/config";
import { remarkAutoTypeTable } from "fumadocs-typescript";
import { remarkAgentEntryMarkdown } from "./lib/agent-entry";
import { rehypeAvailableFromInHeading } from "./lib/available-from-heading";
import { rehypeCjkCodeBreaks } from "./lib/cjk-code-breaks";
import { rehypeCodeOptions } from "./lib/code-block-meta";
import { remarkIntroducedIn } from "./lib/introduced-in";
import { remarkPackageManagerTabs } from "./lib/package-manager-tabs";
import {
  remarkSdkTypeTable,
  remarkTypeTableMarkdown,
  sdkTypeTableOptions,
} from "./lib/sdk-type-table";
import { remarkStackBlocks } from "./lib/stack-blocks";
import { rehypeStackedTables } from "./lib/stacked-tables";

const REPO_ROOT = join(process.cwd(), "../..");

export default defineConfig({
  mdxOptions: {
    remarkNpmOptions: false,
    rehypeCodeOptions,
    remarkPlugins: [
      remarkStackBlocks,
      remarkPackageManagerTabs,
      remarkIntroducedIn,
      remarkSdkTypeTable,
      [remarkAutoTypeTable, sdkTypeTableOptions(REPO_ROOT)],
      remarkTypeTableMarkdown,
      remarkAgentEntryMarkdown,
    ],
    rehypePlugins: (plugins) => [
      ...plugins,
      rehypeAvailableFromInHeading,
      rehypeStackedTables,
      rehypeCjkCodeBreaks,
    ],
  },
});
