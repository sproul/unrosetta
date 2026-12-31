import { readFileSync, readdirSync } from "node:fs";
import type { Strategy_Content } from "../src/strategy_types.ts";

const FIXTURE_DIRECTORY = new URL("../../../fixtures/strategies/", import.meta.url);

export function load_strategy_fixture(name: string): Strategy_Content {
    return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURE_DIRECTORY), "utf8"));
}

export function list_strategy_fixtures(): string[] {
    return readdirSync(FIXTURE_DIRECTORY).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).sort();
}
