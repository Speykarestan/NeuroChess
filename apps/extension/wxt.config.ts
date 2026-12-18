import { defineConfig } from "wxt";
import {
  existsSync,
  linkSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { parseRuntime, runtimeFile } from "./src/runtime";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifestVersion: 3,
  zip: {
    exclude: [runtimeFile, "**/*.env"],
    excludeSources: ["**/.env", "**/.env.*", "**/" + runtimeFile],
  },
  hooks: {
    "build:done"({ config }) {
      const source = join(config.root, ".env");
      const dest = join(config.outDir, runtimeFile);
      rmSync(dest, { force: true });
      if (!existsSync(source)) return;
      const settings = parseRuntime(readFileSync(source, "utf8"));
      if (!settings)
        throw new Error("Check apps/extension/.env against .env.example");
      if (!settings.key) return;
      // Only link the private file in the local unpacked directory. The worker
      // reads it at runtime, so the operator key never enters a JS bundle.
      try {
        symlinkSync(source, dest);
      } catch {
        // Creating symbolic links on Windows may require Developer Mode.
        linkSync(source, dest);
      }
    },
  },
  manifest: {
    name: "NeuroChess · Practice & Review",
    description:
      "تمرین با کامپیوتر و تحلیل بازی با استاک‌فیش و مایا روی سرور محلی شما",
    permissions: ["storage"],
    host_permissions: ["http://127.0.0.1/*"],
    action: { default_title: "NeuroChess · تمرین و تحلیل بازی" },
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'none'; connect-src 'self' http://127.0.0.1:*; base-uri 'none'",
    },
    minimum_chrome_version: "116",
  },
});
