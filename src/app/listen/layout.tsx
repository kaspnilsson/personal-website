import type { Metadata } from "next";

import "./listen.css";

// Private: never linked, never indexed (next.config.ts also sends the header).
export const metadata: Metadata = {
  title: { absolute: "Listen" },
  description: "Private.",
  robots: { index: false, follow: false },
  openGraph: null,
  twitter: null,
};

export default function ListenLayout({ children }: { children: React.ReactNode }) {
  return children;
}
