import type { Metadata } from "next";
import { shareOrigin } from "./blackjack-share";
import { BASE_PATH, BLACKJACK_ORIGIN, RP_ID, SERVED, SITE } from "./config";
import { shareMetadata, SHARE_SITE, type ShareInput } from "./share";

/**
 * This build's public origin, for `og:url` and Next's `metadataBase`: blockula.app for the project
 * site, the passkey host (or NEXT_PUBLIC_BLACKJACK_ORIGIN) for a hosted wallet, and none for the
 * wallet a node serves, which has no host of its own when it's built (lib/share.ts).
 */
export const PUBLIC_ORIGIN: string | null = SITE ? SHARE_SITE : shareOrigin(BLACKJACK_ORIGIN, RP_ID, SERVED);

/** `shareMetadata` for a page of this build. */
export function pageShare(page: Omit<ShareInput, "origin" | "basePath">): Metadata {
  return { metadataBase: PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN) : undefined, ...shareMetadata({ ...page, origin: PUBLIC_ORIGIN, basePath: BASE_PATH }) };
}
