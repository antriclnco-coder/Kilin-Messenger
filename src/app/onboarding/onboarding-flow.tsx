"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AvatarEditor } from "@/components/avatar-editor";
import { ArrowLeftIcon } from "@/components/icons";
import type { AvatarValue } from "@/lib/palette";
import { IdentityForm, type Identity } from "./identity-form";

type Step = "identity" | "avatar";

export function OnboardingFlow({ initial }: { initial: Identity }) {
  const [step, setStep] = useState<Step>("identity");
  const [identity, setIdentity] = useState<Identity>(initial);
  const [value, setValue] = useState<AvatarValue>({
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  // Второй шаг: сохраняем аватар (или пропускаем) и идём в чат.
  async function finish() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не получилось сохранить аватар");
        return;
      }
      router.push("/chat");
    } catch {
      setError("Нет связи с сервером — попробуем без аватара");
      router.push("/chat");
    } finally {
      setBusy(false);
    }
  }

  if (step === "identity") {
    return (
      <IdentityStep
        initial={identity}
        onDone={(next) => {
          setIdentity(next);
          setStep("avatar");
        }}
      />
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => setStep("identity")}
        className="link mb-6 inline-flex items-center gap-1 text-[0.85rem]"
      >
        <ArrowLeftIcon size={16} />
        Назад
      </button>

      <h1 className="font-display text-[1.5rem] font-semibold tracking-[-0.02em]">
        Настройте аватар
      </h1>
      <p className="mb-6 mt-2 text-[0.85rem] text-ink-muted">
        Фото, смайлик или фон — можно поменять потом в профиле.
      </p>

      <AvatarEditor
        username={identity.username}
        value={value}
        onChange={setValue}
      />

      {error && (
        <p role="alert" className="mt-3 text-center text-[0.85rem] text-danger">
          {error}
        </p>
      )}

      <div className="mt-6 space-y-2">
        <button
          onClick={finish}
          disabled={busy}
          className={`press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
            busy ? "cursor-wait opacity-80" : "hover:opacity-90"
          }`}
        >
          {busy ? "Сохраняем…" : "Начать общение"}
        </button>
        <button
          onClick={() => router.push("/chat")}
          className="w-full rounded-control px-6 py-3 text-[0.95rem] text-ink-muted hover:text-ink"
        >
          Пропустить
        </button>
      </div>
    </div>
  );
}

// Шаг «Как вас зовут» — самостоятельный компонент, дальше ведёт onDone.
function IdentityStep({ initial, onDone }: { initial: Identity; onDone: (identity: Identity) => void }) {
  return (
    <div>
      <h1 className="mb-2 font-display text-[1.5rem] font-semibold tracking-[-0.02em]">
        Как вас зовут?
      </h1>
      <p className="mb-8 text-[0.85rem] text-ink-muted">
        Имя увидят собеседники в чатах. Фамилию и телефон можно не указывать.
      </p>
      <IdentityForm initial={initial} onDone={onDone} />
    </div>
  );
}
