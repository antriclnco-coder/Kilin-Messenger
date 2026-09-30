import type { NextConfig } from "next";

// Токен бота: «<число>:<секрет>» (bots.ts).
const BOT_TOKEN = "\\d{6,12}\\:[A-Za-z0-9_-]{20,64}";

const nextConfig: NextConfig = {
  // Драйвер SQLite — нативный модуль: Next не собирает его в бандл, а
  // загружает из node_modules как есть.
  serverExternalPackages: ["better-sqlite3"],

  // Адреса Bot API «как у Telegram»: /bot<токен>/<метод> и /file/bot<токен>/<путь> —
  // так к Kilin подключаются готовые библиотеки для ботов. Настоящие маршруты — /bot/[token]/….
  async rewrites() {
    return [
      { source: `/bot:token(${BOT_TOKEN})/:method`, destination: "/bot/:token/:method" },
      { source: `/file/bot:token(${BOT_TOKEN})/files/:fileId`, destination: "/bot/:token/file/:fileId" },
    ];
  },
};

export default nextConfig;
