// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";
import { deploymentConfig } from "./scripts/deployment.ts";

export default defineConfig(({ command, mode }) => {
  const remoteAI = process.env.INBOX_REMOTE_AI === "1" && process.env.CLOUDFLARE_OFFLINE !== "1";
  const offline = command === "serve" && !remoteAI;
  const deployment = command === "build"
    ? deploymentConfig(loadEnv(mode, process.cwd(), "INBOX_"))
    : undefined;

  return {
    resolve: { tsconfigPaths: true },
    define: { "import.meta.env.INBOX_AI_OFFLINE": JSON.stringify(offline) },
    optimizeDeps: { entries: ["app/**/*.{ts,tsx}"] },
    plugins: [
      cloudflare({
        viteEnvironment: { name: "ssr" },
        remoteBindings: remoteAI,
        config: (config) => {
          // Workers AI has no local emulator. Keep the remote binding opt-in.
          if (offline) delete config.ai;
          if (!deployment) return;
          // Returned overrides concatenate arrays with the defaults. Replace
          // them in place so the example sender cannot survive a real build.
          config.routes = deployment.routes;
          config.send_email = deployment.send_email;
          config.vars = { ...config.vars, ...deployment.vars };
        },
      }),
      tailwindcss(),
      reactRouter(),
    ],
  };
});
