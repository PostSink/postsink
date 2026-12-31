import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config.ts";

export default mergeConfig(base, defineConfig({ test: { include: ["bench/**/*.bench.ts"], reporters: ["default"], testTimeout: 600_000, hookTimeout: 600_000 } }));
