import { log_fail } from "@unrosetta/core";
import pg from "pg";

export type Queryable = {
    query: <Row = Record<string, unknown>>(sql: string, parameters?: unknown[]) => Promise<Row[]>;
    /** Several statements without parameters, for migrations. */
    run_script: (sql: string) => Promise<void>;
};
export type Database = Queryable & {
    transaction: <Result>(action: (transaction: Queryable) => Promise<Result>) => Promise<Result>;
    close: () => Promise<void>;
};

function adapt(source: pg.Pool | pg.PoolClient): Queryable {
    return {
        query: async <Row>(sql: string, parameters: unknown[] = []) => (await source.query(sql, parameters)).rows as Row[],
        run_script: async (sql) => void (await source.query(sql)),
    };
}

export function connect_database(connection_string: string): Database {
    const pool = new pg.Pool({ connectionString: connection_string, max: 10 });
    pool.on("error", (error) => log_fail(`lost an idle database connection: ${error.message}`));
    return {
        ...adapt(pool),
        transaction: async (action) => {
            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                const result = await action(adapt(client));
                await client.query("COMMIT");
                return result;
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally {
                client.release();
            }
        },
        close: () => pool.end(),
    };
}
