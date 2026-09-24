import { getVapidPublicKey } from "@/lib/push";

export async function GET() {
  return Response.json({ publicKey: await getVapidPublicKey() });
}
