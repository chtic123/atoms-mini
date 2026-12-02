import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig(({ command }) => {
  const remoteBindings = process.env.ATOMS_REMOTE_BINDINGS === "true";
  const workersAIRemote = command === "build" || remoteBindings;

  return {
    plugins: [
      react(),
      cloudflare({
        viteEnvironment: { name: "worker" },
        remoteBindings,
        inspectorPort: false,
        config: (config) => ({
          vars: {
            ...config.vars,
            AI_REMOTE_BINDINGS: workersAIRemote ? "true" : "false",
            AI_DEBUG: command === "serve" ? "true" : "false",
          },
        }),
      }),
    ],
    environments: {
      worker: { build: { sourcemap: true } },
    },
  };
});
