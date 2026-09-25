import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kilin Messenger",
    short_name: "Kilin",
    description: "Личный мессенджер Kilin",
    lang: "ru",
    start_url: "/chat",
    display: "standalone",
    background_color: "#fafafa",
    theme_color: "#fafafa",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    // «Поделиться → Kilin» из других приложений (установленное веб-приложение
    // на Android и в Chrome). Файлы принимает service worker (public/sw.js).
    share_target: {
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [{ name: "media", accept: ["image/*", "video/*"] }],
      },
    },
  };
}
