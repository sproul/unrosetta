/** Escapes by default: only markup produced by this tag is inserted unescaped. */
export class Markup {
    readonly text: string;

    constructor(text: string) {
        this.text = text;
    }
}

const ESCAPES: Record<string, string> = { '"': "&quot;", "&": "&amp;", "'": "&#39;", "<": "&lt;", ">": "&gt;" };

function render_value(value: unknown): string {
    if (value instanceof Markup) return value.text;
    if (Array.isArray(value)) return value.map(render_value).join("");
    return value === null || value === undefined ? "" : String(value).replace(/["&'<>]/g, (character) => ESCAPES[character]!);
}

export function html(parts: TemplateStringsArray, ...values: unknown[]): Markup {
    return new Markup(parts.reduce((text, part, index) => text + render_value(values[index - 1]) + part));
}
