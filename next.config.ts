import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Драйвер SQLite — нативный модуль: Next не собирает его в бандл, а
  // загружает из node_modules как есть.
  serverExternalPackages: ["better-sqlite3"],
};

export default nextConfig;
