/** Anonymous installations. The server knows a random id and the hash of a random token, nothing else. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { Database } from "./database.ts";
import { Http_Error } from "./http_error.ts";

function hash_token(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export async function register_installation(database: Database): Promise<{ installation_id: string; token: string }> {
    const installation_id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    await database.query("INSERT INTO installations (installation_id, token_sha256) VALUES ($1, $2)", [installation_id, hash_token(token)]);
    return { installation_id, token };
}

export function make_authenticator(database: Database) {
    return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
        const token = /^Bearer ([\w-]{1,100})$/.exec(request.get("authorization") ?? "")?.[1];
        const rows = token
            ? await database.query<{ installation_id: string }>("SELECT installation_id FROM installations WHERE token_sha256 = $1", [hash_token(token)])
            : [];
        if (!rows[0]) throw new Http_Error(401, "a valid installation token is required");
        response.locals.installation_id = rows[0].installation_id;
        next();
    };
}
