import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { publicProfile } from "@/lib/contacts";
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

  const result = await publicProfile(me.id, username);
  if (!result) {
    notFound();
  }

  return <ProfileView own={result.own} profile={result.profile} />;
}
