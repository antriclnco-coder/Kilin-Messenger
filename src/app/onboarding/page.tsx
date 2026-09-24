import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { OnboardingFlow } from "./onboarding-flow";

export default async function OnboardingPage() {
  const cookieStore = await cookies();
  const user = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!user) {
    redirect("/");
  }
  if (user.username) {
    redirect("/chat");
  }

  return (
    <main className="flex min-h-dvh flex-col justify-center px-6 py-12">
      <div className="mx-auto w-full max-w-[23rem]">
        <OnboardingFlow />
      </div>
    </main>
  );
}
