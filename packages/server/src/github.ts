/**
 * GitHub's device flow: the user types a short code at github.com, and we learn who they are.
 * It needs only a public client id. We ask for no scopes, so the token can read public data only,
 * and it is dropped as soon as the user's id and name are known.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { describe_error, log_fail } from "@unrosetta/core";
import { Http_Error } from "./http_error.ts";

export type Github_User = { id: number; login: string };
export type Device_Authorization = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number };
export type Poll_Result = { state: "ended"; reason: string } | { state: "pending" } | { state: "signed_in"; user: Github_User } | { state: "slow_down" };
export type Github = {
    start_device_flow: () => Promise<Device_Authorization>;
    poll_device_flow: (device_code: string) => Promise<Poll_Result>;
};

const TIMEOUT_MS = 10_000;
const USER_LOOKUPS = 3;
const LOOKUP_PAUSE_MS = 300;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

async function request_json(url: string, options: RequestInit): Promise<any> {
    try {
        const response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
        if (!response.ok) throw new Error(`status ${response.status}`);
        return await response.json();
    } catch (error) {
        throw new Http_Error(502, `the request to GitHub failed: ${(error as Error).message}`);
    }
}

function post_form(url: string, fields: Record<string, string>): Promise<any> {
    return request_json(url, { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams(fields) });
}

function check_device_authorization(reply: any): Device_Authorization {
    if (reply.error) throw new Http_Error(502, `GitHub refused to start a sign-in: ${reply.error}`);
    const { device_code, user_code, verification_uri, expires_in, interval } = reply;
    const is_valid = [device_code, user_code, verification_uri].every((value) => typeof value === "string") && Number.isInteger(expires_in) && Number.isInteger(interval);
    if (!is_valid) throw new Http_Error(502, "GitHub sent an unexpected reply");
    return { device_code, user_code, verification_uri, expires_in, interval };
}

function check_user({ id, login }: any): Github_User {
    if (!Number.isSafeInteger(id) || typeof login !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(login)) throw new Http_Error(502, "GitHub sent an unexpected user");
    return { id, login };
}

/** The device code is spent once we hold the token, so a brief failure here must not waste the user's approval. */
async function look_up_user_patiently(load_user: () => Promise<Github_User>): Promise<Poll_Result> {
    for (let lookup = 1; lookup <= USER_LOOKUPS; lookup++) {
        try {
            return { state: "signed_in", user: await load_user() };
        } catch (error) {
            log_fail(`GitHub user lookup ${lookup}: ${describe_error(error)}`);
            await sleep(LOOKUP_PAUSE_MS);
        }
    }
    return { state: "ended", reason: "GitHub did not say who you are; start again" };
}

export function make_github(client_id: string, web_url = "https://github.com", api_url = "https://api.github.com"): Github {
    const load_user = async (token: string): Promise<Github_User> =>
        check_user(await request_json(`${api_url}/user`, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "unrosetta" } }));
    return {
        start_device_flow: async () => check_device_authorization(await post_form(`${web_url}/login/device/code`, { client_id })),
        poll_device_flow: async (device_code) => {
            const { access_token, error } = await post_form(`${web_url}/login/oauth/access_token`, { client_id, device_code, grant_type: DEVICE_GRANT });
            if (typeof access_token === "string") return look_up_user_patiently(() => load_user(access_token));
            switch (error) {
                case "authorization_pending": return { state: "pending" };
                case "slow_down": return { state: "slow_down" };
                default: return { state: "ended", reason: String(error) };
            }
        },
    };
}
