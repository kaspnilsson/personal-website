import { handleListen } from "@/lib/listen/api.mjs";
import { listenDeps } from "@/lib/listen/runtime.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Phones read audio slowly; allow the stream to stay open.
export const maxDuration = 300;

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, { params }: Context) {
  let deps;
  try {
    deps = await listenDeps();
  } catch (error) {
    console.error("listen setup", error);
    return Response.json(
      { error: "Listen is not set up on this deployment." },
      { status: 503, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } },
    );
  }
  return handleListen(request, (await params).path, deps);
}

export { handle as DELETE, handle as GET, handle as HEAD, handle as PATCH, handle as POST, handle as PUT };
