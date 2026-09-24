"use client";

import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

// Рендер markdown внутри пузыря сообщения.
// Сырой HTML не рендерится (react-markdown по умолчанию его экранирует),
// поэтому сообщения безопасны даже от недоверенных отправителей.
export function Markdown({ text, own }: { text: string; own: boolean }) {
  return (
    <div className={`md ${own ? "md-own" : "md-in"}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          a: (props) => (
            <a {...props} target="_blank" rel="noopener noreferrer nofollow" />
          ),
          img: (props) => (
            // Пользовательские ссылки ведут куда угодно — next/image требует
            // заранее сконфигурированных доменов, поэтому обычный img.
            /* eslint-disable-next-line @next/next/no-img-element */
            <img {...props} loading="lazy" alt={props.alt ?? ""} />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
