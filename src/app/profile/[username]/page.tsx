import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getUserByUsername, getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { isOnline } from "@/lib/chat-store";
import { ProfileView } from "./profile-view";

export default async function ProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const cookieStore = await cookies();
  const me = await getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!me) {
    redirect("/");
  }

  const user = await getUserByUsername(username);
  if (!user) {
    notFound();
  }

  return (
    <ProfileView
      own={user.id === me.id}
      profile={{
        username: user.username ?? username,
        bio: user.bio,
        avatar: user.avatar,
        emoji: user.emoji,
        color: user.color,
        gradient: user.gradient,
        memberSince: user.createdAt,
        online: isOnline(user.lastSeenAt),
        lastSeenAt: user.lastSeenAt || null,
      }}
    />
  );
}
