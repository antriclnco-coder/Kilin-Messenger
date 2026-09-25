import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AuthForm } from "./auth-form";
import { getUserBySessionToken, needsSetup, SESSION_COOKIE } from "@/lib/auth";

export default async function Home() {
  const cookieStore = await cookies();
  const user = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (user) {
    redirect(needsSetup(user) ? "/onboarding" : "/chat");
  }

  return (
    <main className="relative flex min-h-dvh flex-col justify-center px-6 py-12">
      {/* Бренд-знак живёт в углу, форма — центр внимания */}
      <div className="absolute left-6 top-6 flex items-center gap-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon-192.png" alt="Kilin" className="size-8 rounded-[10px]" />
        <span className="font-display text-[1rem] font-semibold tracking-[-0.02em]">Kilin</span>
      </div>
      <div className="mx-auto w-full max-w-[23rem]">
        <p className="mb-8 text-[0.9rem] leading-relaxed text-ink-muted">
          Переписка без лишнего. Только вы и собеседник.
        </p>
        <AuthForm />
      </div>
    </main>
  );
}
