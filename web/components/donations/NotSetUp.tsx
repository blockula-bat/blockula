import Link from "next/link";
import { SERVED } from "@/lib/config";

/** What both donation pages say in a build with no donation service (NEXT_PUBLIC_DONATIONS_API unset, or the wallet a node serves). */
export function NotSetUp({ title }: { title: string }) {
  return (
    <main className="narrow stack-lg">
      <Link href="/" className="back">← Home</Link>
      <h1>{title}</h1>
      <p className="m0" data-testid="donations-off">
        Donations aren&apos;t set up here.{SERVED ? " This wallet is served by its node and talks only to that node, so it can't reach a donation service." : ""}
      </p>
    </main>
  );
}
