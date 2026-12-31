import { readFileSync } from "node:fs";
import { require_command_output } from "./command_runner.ts";

export type Plist_Value = string | number | boolean | Plist_Value[] | { [key: string]: Plist_Value };
type Token = { tag: string; is_closing: boolean; is_empty: boolean; text: string };

const ENTITIES: Record<string, string> = { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"' };

function decode_entities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (entity, name: string) => {
        if (name.startsWith("#x")) return String.fromCodePoint(parseInt(name.slice(2), 16));
        if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
        return ENTITIES[name] ?? entity;
    });
}

/** Each token is a tag plus the text that follows it. */
function tokenize(xml: string): Token[] {
    const body = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<[?!][^>]*>/g, "");
    return [...body.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>([^<]*)/g)].map(([, closing, tag, empty, text]) =>
        ({ tag: tag!, is_closing: closing === "/", is_empty: empty === "/", text: text! }));
}

class Plist_Parser {
    private position = 0;
    private readonly tokens: Token[];

    constructor(xml: string) {
        this.tokens = tokenize(xml).filter(({ tag }) => tag !== "plist");
    }

    private next(): Token {
        const token = this.tokens[this.position++];
        if (!token) throw new Error("FAIL property list ends unexpectedly");
        return token;
    }

    private at_end_of(tag: string): boolean {
        const token = this.tokens[this.position];
        if (!token?.is_closing || token.tag !== tag) return false;
        this.position++;
        return true;
    }

    private read_text(token: Token): string {
        if (token.is_empty) return "";
        if (!this.at_end_of(token.tag)) throw new Error(`FAIL property list has an unclosed <${token.tag}>`);
        return decode_entities(token.text);
    }

    private read_array(): Plist_Value[] {
        const values: Plist_Value[] = [];
        while (!this.at_end_of("array")) values.push(this.read_value());
        return values;
    }

    private read_dictionary(): { [key: string]: Plist_Value } {
        const entries: [string, Plist_Value][] = [];
        while (!this.at_end_of("dict")) {
            const key = this.next();
            if (key.tag !== "key") throw new Error(`FAIL property list has <${key.tag}> where a key belongs`);
            entries.push([this.read_text(key), this.read_value()]);
        }
        return Object.fromEntries(entries);
    }

    read_value(): Plist_Value {
        const token = this.next();
        switch (token.tag) {
            case "array": return token.is_empty ? [] : this.read_array();
            case "dict": return token.is_empty ? {} : this.read_dictionary();
            case "false": return token.is_empty ? false : (this.read_text(token), false);
            case "integer":
            case "real": return Number(this.read_text(token));
            case "true": return token.is_empty ? true : (this.read_text(token), true);
            default: return this.read_text(token);
        }
    }
}

export function parse_xml_plist(xml: string): Plist_Value {
    return new Plist_Parser(xml).read_value();
}

/** Reads an XML or binary property list; returns null when it is missing, unreadable or malformed. */
export function read_plist_dictionary(path: string): { [key: string]: Plist_Value } | null {
    try {
        const content = readFileSync(path);
        const is_binary = content.subarray(0, 6).toString("latin1") === "bplist";
        const xml = is_binary ? require_command_output("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", path]) : content.toString("utf8");
        const value = parse_xml_plist(xml);
        return typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}
