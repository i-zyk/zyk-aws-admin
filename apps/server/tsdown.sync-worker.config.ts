import { defineConfig } from "tsdown";

export default defineConfig({
	clean: true,
	deps: { alwaysBundle: [/.*/] },
	entry: { index: "./src/sync-worker-lambda.ts" },
	format: "esm",
	outDir: "./dist-sync-worker",
	platform: "node",
	sourcemap: true,
	target: "node24",
});
