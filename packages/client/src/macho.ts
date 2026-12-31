/** Minimal Mach-O reader: which CPU types a file supports, and whether it carries a code signature. */
import { closeSync, openSync, readSync, statSync } from "node:fs";

export type Macho_Summary = { architectures: string[]; has_code_signature: boolean };

const CPU_TYPE_NAMES: Record<number, string> = { 7: "i386", 12: "arm", 18: "ppc", 0x01000007: "x86_64", 0x0100000c: "arm64", 0x01000012: "ppc64" };
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const THIN_MAGICS = new Set([0xfeedface, 0xfeedfacf]);
const LC_CODE_SIGNATURE = 0x1d;
/** Java class files share FAT_MAGIC; their next field (the class version) is always larger than this. */
const LARGEST_SLICE_COUNT = 20;
const LARGEST_LOAD_COMMANDS_BYTES = 1024 * 1024;

function read_bytes(descriptor: number, offset: number, length: number): Buffer {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, readSync(descriptor, buffer, 0, length, offset));
}

type Slice = { cpu_type: number; offset: number };

function read_fat_slices(descriptor: number, magic: number, slice_count: number): Slice[] {
    const entry_size = magic === FAT_MAGIC_64 ? 32 : 20;
    const table = read_bytes(descriptor, 8, entry_size * slice_count);
    if (table.length < entry_size * slice_count) return [];
    return Array.from({ length: slice_count }, (_, index) => {
        const entry = table.subarray(index * entry_size);
        const offset = magic === FAT_MAGIC_64 ? Number(entry.readBigUInt64BE(8)) : entry.readUInt32BE(8);
        return { cpu_type: entry.readUInt32BE(0), offset };
    });
}

function slice_has_code_signature(descriptor: number, slice_offset: number): boolean {
    const header = read_bytes(descriptor, slice_offset, 28);
    if (header.length < 28 || !THIN_MAGICS.has(header.readUInt32LE(0))) return false;
    const header_size = header.readUInt32LE(0) === 0xfeedfacf ? 32 : 28;
    const commands_size = Math.min(header.readUInt32LE(20), LARGEST_LOAD_COMMANDS_BYTES);
    const commands = read_bytes(descriptor, slice_offset + header_size, commands_size);
    for (let position = 0; position + 8 <= commands.length;) {
        if (commands.readUInt32LE(position) === LC_CODE_SIGNATURE) return true;
        const command_size = commands.readUInt32LE(position + 4);
        if (command_size < 8) return false;
        position += command_size;
    }
    return false;
}

function read_slices(descriptor: number): Slice[] {
    const header = read_bytes(descriptor, 0, 8);
    if (header.length < 8) return [];
    if (THIN_MAGICS.has(header.readUInt32LE(0))) return [{ cpu_type: header.readUInt32LE(4), offset: 0 }];
    const magic = header.readUInt32BE(0);
    const slice_count = header.readUInt32BE(4);
    const is_fat = (magic === FAT_MAGIC || magic === FAT_MAGIC_64) && slice_count <= LARGEST_SLICE_COUNT;
    return is_fat ? read_fat_slices(descriptor, magic, slice_count) : [];
}

function open_for_reading(path: string): number | null {
    try {
        return statSync(path).isFile() ? openSync(path, "r") : null;
    } catch {
        return null;
    }
}

/** Returns null when the file is unreadable or is not Mach-O. */
export function read_macho(path: string): Macho_Summary | null {
    const descriptor = open_for_reading(path);
    if (descriptor === null) return null;
    try {
        const slices = read_slices(descriptor);
        if (slices.length === 0) return null;
        return {
            architectures: slices.map(({ cpu_type }) => CPU_TYPE_NAMES[cpu_type] ?? `cpu_${cpu_type}`),
            has_code_signature: slice_has_code_signature(descriptor, slices[0]!.offset),
        };
    } finally {
        closeSync(descriptor);
    }
}
