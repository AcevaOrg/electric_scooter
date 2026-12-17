import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { createHash } from "crypto";

/**
 * Content security policy for the built app: only the app's own files run, and it talks only to
 * its own Supabase project. Inline scripts in index.html are allowed by their hash. Not used by
 * the dev server, whose hot reload needs inline scripts.
 */
function contentSecurityPolicy(supabaseUrl: string): Plugin {
  let cloud = "";
  try {
    if (supabaseUrl) {
      const u = new URL(supabaseUrl);
      cloud = ` ${u.origin} wss://${u.host}`;
    }
  } catch {
    cloud = "";
  }
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
          (m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`
        );
        const policy = [
          "default-src 'self'",
          `script-src 'self' ${hashes.join(" ")}`.trim(),
          // Printouts are written with their own <style> and style="" (see lib/showroom/print.ts).
          "style-src 'self' 'unsafe-inline'",
          // Logos, photos and QR codes are kept as data: URLs; downloads use blob: URLs.
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          `connect-src 'self'${cloud}`,
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join("; ");
        return html.replace("<head>", `<head>
    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // The desktop build has no cloud address (see `define` below).
  const supabaseUrl = mode === "desktop" ? "" : loadEnv(mode, process.cwd(), "VITE_").VITE_SUPABASE_URL || "";
  return {
  // Relative asset paths so the built app also loads from file:// inside Electron.
  base: "./",
  // `--mode desktop` (npm run dist) is the Windows app that runs on one computer: no cloud address
  // or key goes into it, whatever the .env file says, so it always starts in local mode.
  define:
    mode === "desktop"
      ? {
          "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(""),
          "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(""),
        }
      : undefined,
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react(), contentSecurityPolicy(supabaseUrl)],
  build: {
    target: "chrome110", // Electron / modern browsers: no legacy transforms, smaller and faster code
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // Heavy libraries load in their own cached chunks instead of one huge file.
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          const p = id.replace(/\\/g, "/");
          if (/\/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(p)) return "react";
          if (id.includes("@supabase")) return "supabase";
          if (id.includes("dexie")) return "dexie";
          if (id.includes("@radix-ui")) return "radix";
          // Small helpers used by the whole app. Left unassigned, they were pulled into the chart
          // chunk (recharts uses clsx too), so every start loaded and ran the charts library.
          if (/\/node_modules\/(clsx|tailwind-merge|class-variance-authority)\//.test(p)) return "ui-utils";
          if (id.includes("recharts") || id.includes("d3-")) return "charts";
          if (id.includes("xlsx") || id.includes("jspdf") || id.includes("html2canvas")) return "export";
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  };
});
