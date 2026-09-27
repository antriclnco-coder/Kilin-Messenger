import { getUserFromRequest } from "@/lib/auth";
import { getIceConfig } from "@/lib/turn";

// STUN/TURN для звонка. Только после входа: в ответе логины от TURN,
// у каждого человека свои и временные.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  return Response.json(await getIceConfig(user.id), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
