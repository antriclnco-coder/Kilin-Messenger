import { getUserFromRequest } from "@/lib/auth";
import { getIceServers } from "@/lib/turn";

// STUN/TURN для звонка. Только после входа: в ответе логины от TURN.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  return Response.json(
    { iceServers: await getIceServers() },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
