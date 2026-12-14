import { z } from "zod";
import { runner } from "../../client/schemas";

export const mappingView = z.object({ threadId: z.string().min(1).max(128), hostId: z.string().min(1).max(128),
  runnerId: z.string().min(1).max(128).optional(), inventory: z.array(runner).max(1000), canWrite: z.boolean() });
export type MappingView = z.infer<typeof mappingView>;
