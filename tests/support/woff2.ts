import { brotliDecompressSync } from "node:zlib";

/**
 * Just enough of a WOFF2 reader (https://www.w3.org/TR/WOFF2/) to list the
 * OpenType features (GSUB) and variation axes (fvar) a font file really has.
 * STYLE-2: a subset built from Google Fonts dropped cv01/ss03/zero, so the
 * font-feature-settings of DESIGN.md silently did nothing.
 */
const KNOWN_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT",
  "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH",
  "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar",
  "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

function base128(bytes: Buffer, at: { pos: number }): number {
  let value = 0;
  for (let i = 0; i < 5; i += 1) {
    const byte = bytes[at.pos++]!;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error("bad UIntBase128");
}

/** The uncompressed tables of a WOFF2 file, tag → bytes. */
export function woff2Tables(file: Buffer): Map<string, Buffer> {
  if (file.toString("latin1", 0, 4) !== "wOF2") throw new Error("not a WOFF2 file");
  const numTables = file.readUInt16BE(12);
  const compressedSize = file.readUInt32BE(20);
  const at = { pos: 48 };
  const entries: { tag: string; length: number }[] = [];
  for (let i = 0; i < numTables; i += 1) {
    const flags = file[at.pos++]!;
    let tag = KNOWN_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = file.toString("latin1", at.pos, at.pos + 4);
      at.pos += 4;
    }
    const version = (flags >> 6) & 3;
    const origLength = base128(file, at);
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    const length = transformed ? base128(file, at) : origLength;
    entries.push({ tag: tag!, length });
  }
  const data = brotliDecompressSync(file.subarray(at.pos, at.pos + compressedSize));
  const tables = new Map<string, Buffer>();
  let offset = 0;
  for (const { tag, length } of entries) {
    tables.set(tag, data.subarray(offset, offset + length));
    offset += length;
  }
  return tables;
}

/** The feature tags of the font's GSUB table (cv01, ss03, zero, …). */
export function gsubFeatures(file: Buffer): Set<string> {
  const gsub = woff2Tables(file).get("GSUB");
  if (!gsub) return new Set();
  const list = gsub.readUInt16BE(6);
  const count = gsub.readUInt16BE(list);
  const tags = new Set<string>();
  for (let i = 0; i < count; i += 1) tags.add(gsub.toString("latin1", list + 2 + i * 6, list + 6 + i * 6));
  return tags;
}

/** The variation axes of the font's fvar table (wght, opsz, …). */
export function variationAxes(file: Buffer): string[] {
  const fvar = woff2Tables(file).get("fvar");
  if (!fvar) return [];
  const axesOffset = fvar.readUInt16BE(4);
  const count = fvar.readUInt16BE(8);
  const size = fvar.readUInt16BE(10);
  return Array.from({ length: count }, (_, i) => fvar.toString("latin1", axesOffset + i * size, axesOffset + i * size + 4));
}
