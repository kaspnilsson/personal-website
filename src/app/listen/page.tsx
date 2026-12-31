import { headers } from "next/headers";

import { pageAccess } from "@/lib/listen/runtime.mjs";

import { Login } from "./login";
import { Player } from "./player";

export const dynamic = "force-dynamic";

export default async function ListenPage() {
  const access = pageAccess((await headers()).get("cookie"));
  if (access === "unconfigured") {
    return (
      <main className="listen-gate">
        <div className="listen-gate-form">
          <h1>Listen</h1>
          <p className="listen-quiet">This page is not set up yet.</p>
        </div>
      </main>
    );
  }
  if (access === "out") {
    return (
      <main className="listen-gate">
        <Login heading />
      </main>
    );
  }
  return <Player />;
}
