import { z } from "zod";

const schema = z.object({
  CABIN_MODEL: z.string({ error: "is required: the model ID, as your host names it" }).min(1),
  CABIN_BASE_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:11434/v1"),
  CABIN_API_KEY: z.string().optional(),
  CABIN_CONTEXT_SIZE: z.coerce.number().int().positive().optional(),
  CABIN_MAX_STEPS: z.coerce.number().int().positive().optional(),
  CABIN_SHELL: z.string().min(1).optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // An empty variable counts as unset.
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const result = schema.safeParse(set);
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("\n"));
  }
  return result.data;
}
