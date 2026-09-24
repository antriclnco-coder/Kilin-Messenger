import type { Metadata, Viewport } from "next";
import { Golos_Text, Lora } from "next/font/google";
import "./globals.css";
import { AddToHomePrompt } from "@/components/add-to-home";

// Golos Text, not Archivo: Archivo ships no Cyrillic subset, so every Russian
// glyph on this page was silently falling through to the system sans. Golos is
// also the more honest choice here — a grotesque drawn for Cyrillic UI.
const display = Golos_Text({
  variable: "--font-display",
  subsets: ["latin", "cyrillic"],
  weight: ["400", "500", "600"],
});

// Lora, not Newsreader: Newsreader has no Cyrillic subset, and this UI is Russian.
const body = Lora({
  variable: "--font-body",
  subsets: ["latin", "cyrillic"],
  weight: ["400"],
});

export const metadata: Metadata = {
  title: "Kilin Messenger (beta)",
  description: "Вход и регистрация в Kilin Messenger по электронной почте.",
  appleWebApp: {
    capable: true,
    title: "Kilin",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android Chrome: клавиатура сжимает саму раскладку, а не накрывает её.
  // iOS эту настройку игнорирует — там высоту ведёт visualViewport в chat-client.
  interactiveWidget: "resizes-content",
  themeColor: "#fafafa",
};

/*
  Тема ставится до первой отрисовки: data-theme на <html> переключает
  CSS-переменные в globals.css. Выбор хранится в localStorage: system |
  light | dark (system — по prefers-color-scheme). Заодно красим
  theme-color браузера в цвет страницы.
*/
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("kilin:theme");var dark=t==="dark"||((!t||t==="system")&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(dark){document.documentElement.dataset.theme="dark";var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content","#0e1114");}}catch(e){}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru" className={`${display.variable} ${body.variable} h-full`}>
      <head>
        {/* iOS < 16.4 запускает сайт с домашнего экрана отдельным приложением
            только по этому мета-тегу; новый iOS берёт display: standalone из манифеста. */}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full">
        {children}
        <AddToHomePrompt />
      </body>
    </html>
  );
}