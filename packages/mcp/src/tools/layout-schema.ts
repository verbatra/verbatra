import { z } from "zod";

export const misplacedKeysSchema = z
  .array(
    z.object({
      key: z.string(),
      expectedIn: z.string(),
      foundIn: z.array(z.string()).readonly(),
    }),
  )
  .readonly();

export const strayCopiesSchema = z
  .array(
    z.object({
      key: z.string(),
      keptIn: z.string(),
      copiesIn: z.array(z.string()).readonly(),
    }),
  )
  .readonly();

export const orphanedInSchema = z
  .array(z.object({ key: z.string(), files: z.array(z.string()).readonly() }))
  .readonly();
