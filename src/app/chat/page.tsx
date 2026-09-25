import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getUserBySessionToken, needsSetup, SESSION_COOKIE } from "@/lib/auth";
import { fullName } from "@/lib/phone";
import ChatClient from "./chat-client";

export default async function ChatPage() {
  const cookieStore = await cookies();
  const user = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!user) {
    redirect("/");
  }
  if (!user.username || needsSetup(user)) {
    redirect("/onboarding");
  }

  return (
    <ChatClient
      me={{
        username: user.username,
        fullName: fullName(user.firstName, user.lastName) || null,
        avatar: user.avatar,
        emoji: user.emoji,
        color: user.color,
        gradient: user.gradient,
      }}
    />
  );
}
