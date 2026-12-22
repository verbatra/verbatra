import { loader } from "fumadocs-core/source";
import { pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { z } from "zod";
import { i18n } from "@/lib/i18n";
import { expiringStatusPlugin, RELEASED_VERSIONS } from "@/lib/new-status";
import { PAGE_TYPES } from "@/lib/page-type";
import { sidebarTitlePlugin } from "@/lib/sidebar-title";
import { STACK_IDS } from "@/lib/stacks";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    async: false,
    schema: pageSchema.extend({
      status: z.string().optional(),
      seoTitle: z.string().optional(),
      sidebarTitle: z.string().optional(),
      tocDepth: z.number().int().min(2).max(4).optional(),
      codeHeadings: z.boolean().optional(),
      type: z.enum(PAGE_TYPES).optional(),
      stack: z.enum(STACK_IDS).optional(),
    }),
    postprocess: { valueToExport: ["introducedIn"] },
  },
});

export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
  i18n,
  plugins: [sidebarTitlePlugin(), expiringStatusPlugin(RELEASED_VERSIONS)],
});
