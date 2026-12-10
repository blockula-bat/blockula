import type { Metadata } from "next";
import { Suspense } from "react";
import { Splash } from "@/components/Gate";
import { COPY } from "@/lib/blackjack-copy";
import { pageShare } from "@/lib/share-app";
import BlackjackView from "./view";

export const metadata: Metadata = {
  ...pageShare({ title: `${COPY.title} · Blockula`, description: "One hand against the dealer, played with FANG. Every card can be checked.", path: "/blackjack" }),
  description: COPY.share.description,
};

/** The blackjack table: a game played with FANG (app/blackjack/view.tsx). The table comes from `?table=` or the build. */
export default function Page() {
  return (
    <Suspense fallback={<Splash />}>
      <BlackjackView />
    </Suspense>
  );
}
