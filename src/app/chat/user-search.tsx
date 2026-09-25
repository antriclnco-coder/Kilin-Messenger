"use client";

import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { VerifiedBadge } from "@/components/verified";
import { displayName, isSupportUsername } from "@/lib/support";

export type PersonResult = {
  username: string;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  online: boolean;
};

const SEARCH_DEBOUNCE_MS = 250;
const MIN_QUERY_LENGTH = 2;

// Нормализуем так же, как сервер: регистр и ведущий @ не важны.
export function normalizeUsernameQuery(query: string): string {
  return query.trim().toLowerCase().replace(/^@/, "");
}

// Люди по логину, имени или фамилии — с задержкой на ввод. Ответ устаревшего запроса
// отбрасывается: его отменяет следующий.
export function useUserSearch(query: string): { people: PersonResult[]; loading: boolean } {
  const q = normalizeUsernameQuery(query);
  const [state, setState] = useState<{ q: string; people: PersonResult[] }>({ q: "", people: [] });

  useEffect(() => {
    if (q.length < MIN_QUERY_LENGTH) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/users/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const data = (await response.json()) as { users: PersonResult[] };
        setState({ q, people: data.users });
      } catch {
        // Отменён следующим запросом или нет связи — оставляем прошлый ответ.
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  if (q.length < MIN_QUERY_LENGTH) return { people: [], loading: false };
  return { people: state.q === q ? state.people : [], loading: state.q !== q };
}

export function PersonRow({
  person,
  busy,
  onPick,
}: {
  person: PersonResult;
  busy: boolean;
  onPick: (username: string) => void;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => onPick(person.username)}
      className="flex w-full items-center gap-3 rounded-full px-4 py-2 text-left transition-colors hover:bg-ink/3 disabled:opacity-60"
    >
      <Avatar
        username={person.username}
        avatar={person.avatar}
        emoji={person.emoji}
        color={person.color}
        gradient={person.gradient}
        size={40}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className="truncate font-medium">{displayName(person.username, person.fullName)}</span>
          {isSupportUsername(person.username) && <VerifiedBadge size={13} />}
        </span>
        <span className="block truncate text-[0.8rem] text-ink-muted">
          @{person.username}
          {person.online ? " · в сети" : ""}
        </span>
      </span>
    </button>
  );
}
