import type { Database } from "./database.ts";
import { Http_Error } from "./http_error.ts";

const RESERVATION_MINUTES = 30;
const PRODUCT_ID_PATTERN = /^[a-z]+:[a-z0-9][a-z0-9@/+._-]{0,190}$/;

/** Taking over succeeds only for the same installation or after expiry, in one atomic statement. */
export async function reserve_discovery(database: Database, installation_id: string, product_id: unknown, version: unknown): Promise<Date> {
    const version_text = version === null ? "unknown" : version;
    if (typeof product_id !== "string" || !PRODUCT_ID_PATTERN.test(product_id) || typeof version_text !== "string" || version_text.length > 100) {
        throw new Http_Error(400, "a reservation has a product_id and a version");
    }
    const rows = await database.query<{ expires_at: Date }>(
        `INSERT INTO discovery_reservations AS r (product_id, version, installation_id, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4))
         ON CONFLICT (product_id, version) DO UPDATE SET installation_id = excluded.installation_id, expires_at = excluded.expires_at
         WHERE r.installation_id = excluded.installation_id OR r.expires_at < now() RETURNING expires_at`,
        [product_id, version_text, installation_id, RESERVATION_MINUTES]);
    if (!rows[0]) throw new Http_Error(409, "another installation is already looking for a strategy for this product");
    return rows[0].expires_at;
}
