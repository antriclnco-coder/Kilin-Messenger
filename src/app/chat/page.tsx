import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import ChatClient from "./chat-client";

export default async function ChatPage() {
  const cookieStore = await cookies();
  const user = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!user) {
    redirect("/");
  }
  if (!user.username) {
    redirect("/onboarding");
  }

  return (
    <ChatClient
      me={{
        username: user.username,
        avatar: user.avatar,
        emoji: user.emoji,
        color: user.color,
        gradient: user.gradient,
      }}
    />
  );
}
