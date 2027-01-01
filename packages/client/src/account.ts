/** Optional sign-in, for people who want credit for the strategies they contribute. */
import { setTimeout as sleep } from "node:timers/promises";
import { continue_sign_in, start_sign_in, type Account } from "./server_client.ts";

const LEVEL_DESCRIPTIONS: Record<Account["level"], string> = {
    contributor: "contributor: at least one of your strategies is approved",
    none: "no approved strategies yet",
    proven_contributor: "proven contributor: a strategy of yours also worked for somebody else",
};

export function describe_account({ login, level }: Account): string {
    return `${login ? `Signed in with GitHub as ${login}` : "Anonymous"}, ${LEVEL_DESCRIPTIONS[level]}`;
}

/** Returns the GitHub user name once the user has entered the code in a browser. */
export async function sign_in(print: (line: string) => void): Promise<string> {
    const { user_code, verification_uri, interval_seconds, expires_in_seconds } = await start_sign_in();
    print("Your GitHub user name will be shown publicly next to the strategies you contribute.");
    print(`Open ${verification_uri} and enter the code ${user_code}`);
    const deadline = Date.now() + expires_in_seconds * 1000;
    let wait_seconds = interval_seconds;
    while (Date.now() < deadline) {
        await sleep(wait_seconds * 1000);
        const progress = await continue_sign_in();
        if (progress?.status === "signed_in") return progress.login;
        wait_seconds = progress?.interval_seconds ?? wait_seconds;
    }
    throw new Error("FAIL the code expired; run: unrosetta sign_in");
}
