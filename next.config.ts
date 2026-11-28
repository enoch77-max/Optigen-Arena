import type { NextConfig } from "next";

const isStatic = process.env.STATIC_EXPORT === "1" || process.env.CF_PAGES === "1";

const nextConfig: NextConfig = {
  output: isStatic ? "export" : undefined,
  pageExtensions: isStatic ? ["tsx", "ts"] : ["api.ts", "tsx", "ts"],
  env: {
    NEXT_PUBLIC_STORAGE_MODE: "shared",
  },
};

export default nextConfig;
