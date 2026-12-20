import { describe, expect, it } from "vitest";
import { getDefaultRetention, getSavedRetention, setDefaultRetention } from "../worker/settings";
import type { Env } from "../worker/env";

function fakeEnv(extra: Partial<Env> = {}): Env {
  const rows = new Map<string, string>();
  const DB = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() { return rows.has(args[0] as string) ? { value: rows.get(args[0] as string)! } : null; },
        async run() { if (sql.startsWith("INSERT")) rows.set(args[0] as string, args[1] as string); return {}; },
      };
      return stmt;
    },
  };
  return { DB, ...extra } as unknown as Env;
}

describe("default retention", () => {
  it("is 90 days when nothing is configured (no deploy-time var needed)", async () => {
    expect(await getDefaultRetention(fakeEnv())).toBe(90);
  });

  it("uses the dashboard setting, which wins over the optional env var; 0 means forever", async () => {
    const env = fakeEnv({ DEFAULT_RETENTION_DAYS: "30" });
    expect(await getDefaultRetention(env)).toBe(30);
    await setDefaultRetention(env, 7);
    expect(await getDefaultRetention(env)).toBe(7);
    await setDefaultRetention(env, 0);
    expect(await getDefaultRetention(env)).toBe(0);
  });

  it("knows when nothing was saved, whatever the env var says", async () => {
    const env = fakeEnv({ DEFAULT_RETENTION_DAYS: "30" });
    expect(await getSavedRetention(env)).toBeNull();
    await setDefaultRetention(env, 0);
    expect(await getSavedRetention(env)).toBe(0);
    await setDefaultRetention(env, 14);
    expect(await getSavedRetention(env)).toBe(14);
  });

  it("ignores junk env values", async () => {
    expect(await getDefaultRetention(fakeEnv({ DEFAULT_RETENTION_DAYS: "abc" }))).toBe(90);
    expect(await getDefaultRetention(fakeEnv({ DEFAULT_RETENTION_DAYS: "" }))).toBe(90);
  });
});
