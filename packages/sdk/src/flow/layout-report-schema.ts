import { z } from "zod";

export const misplacedKeySchema = z.object({
  key: z.string(),
  expectedIn: z.string(),
  foundIn: z.array(z.string()).readonly(),
});
