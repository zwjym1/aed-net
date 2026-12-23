const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = (CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  const mod = 65521;
  let a = 1;
  let b = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    a = (a + bytes[index]) % mod;
    b = (b + a) % mod;
  }
  return (((b << 16) | a) >>> 0);
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let index = 0; index < 4; index += 1) {
    chunk[4 + index] = type.charCodeAt(index);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/**
 * 零依赖 PNG 编码器：8-bit RGBA + stored DEFLATE 块（无压缩但完全符合 PNG/zlib 规范）。
 */
export function encodeRgbaToPng(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Uint8Array {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  if (rgba.length < safeWidth * safeHeight * 4) {
    throw new Error("RGBA buffer is smaller than width * height * 4");
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, safeWidth, false);
  ihdrView.setUint32(4, safeHeight, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowBytes = safeWidth * 4;
  const raw = new Uint8Array(safeHeight * (rowBytes + 1));
  for (let y = 0; y < safeHeight; y += 1) {
    const rawOffset = y * (rowBytes + 1);
    raw[rawOffset] = 0; // filter type 0 (None)
    const sourceOffset = y * rowBytes;
    raw.set(rgba.subarray(sourceOffset, sourceOffset + rowBytes), rawOffset + 1);
  }

  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const zlib = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  let cursor = 0;
  zlib[cursor] = 0x78;
  zlib[cursor + 1] = 0x01;
  cursor += 2;
  for (let offset = 0; offset < raw.length; offset += maxBlock) {
    const length = Math.min(maxBlock, raw.length - offset);
    const isLast = offset + length >= raw.length;
    zlib[cursor] = isLast ? 1 : 0;
    zlib[cursor + 1] = length & 0xff;
    zlib[cursor + 2] = (length >>> 8) & 0xff;
    const inverted = ~length & 0xffff;
    zlib[cursor + 3] = inverted & 0xff;
    zlib[cursor + 4] = (inverted >>> 8) & 0xff;
    cursor += 5;
    zlib.set(raw.subarray(offset, offset + length), cursor);
    cursor += length;
  }
  if (raw.length === 0) {
    zlib[cursor] = 1;
    zlib[cursor + 1] = 0;
    zlib[cursor + 2] = 0;
    zlib[cursor + 3] = 0xff;
    zlib[cursor + 4] = 0xff;
    cursor += 5;
  }
  const checksum = adler32(raw);
  zlib[cursor] = (checksum >>> 24) & 0xff;
  zlib[cursor + 1] = (checksum >>> 16) & 0xff;
  zlib[cursor + 2] = (checksum >>> 8) & 0xff;
  zlib[cursor + 3] = checksum & 0xff;

  return concatBytes([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", zlib),
    makeChunk("IEND", new Uint8Array(0)),
  ]);
}

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index];
    const b1 = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const b2 = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    output += BASE64_CHARS[(triplet >>> 18) & 63];
    output += BASE64_CHARS[(triplet >>> 12) & 63];
    output += index + 1 < bytes.length ? BASE64_CHARS[(triplet >>> 6) & 63] : "=";
    output += index + 2 < bytes.length ? BASE64_CHARS[triplet & 63] : "=";
  }
  return output;
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const length = Math.floor((clean.length * 3) / 4) - padding;
  const output = new Uint8Array(Math.max(0, length));
  let outputIndex = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[index]);
    const c1 = BASE64_CHARS.indexOf(clean[index + 1]);
    const c2 = clean[index + 2] === "=" ? 0 : BASE64_CHARS.indexOf(clean[index + 2]);
    const c3 = clean[index + 3] === "=" ? 0 : BASE64_CHARS.indexOf(clean[index + 3]);
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outputIndex < output.length) {
      output[outputIndex] = (triplet >>> 16) & 0xff;
      outputIndex += 1;
    }
    if (outputIndex < output.length) {
      output[outputIndex] = (triplet >>> 8) & 0xff;
      outputIndex += 1;
    }
    if (outputIndex < output.length) {
      output[outputIndex] = triplet & 0xff;
      outputIndex += 1;
    }
  }
  return output;
}
