#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run_cli } from "./commands.ts";

/** Without a terminal nobody can answer, and silence is not consent. */
async function confirm(question: string): Promise<boolean> {
    if (!process.stdin.isTTY) return false;
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    const answer = (await terminal.question(`${question} [y/N] `)).trim();
    terminal.close();
    return answer.toLowerCase() === "y";
}

process.exitCode = await run_cli(process.argv.slice(2), { print: (line) => console.log(line), confirm });
