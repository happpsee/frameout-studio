const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function updateCrc(crc: number, bytes: Uint8Array): number {
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return crc;
}

export async function checksum(
  blob: Blob,
  signal?: AbortSignal,
  onVerified?: (bytes: number) => void,
): Promise<number> {
  let crc = -1;
  // Read in bounded chunks, including when a project contains several long videos.
  const chunk = 2 * 1024 * 1024;
  for (let at = 0; at < blob.size; at += chunk) {
    signal?.throwIfAborted();
    const bytes = await blob.slice(at, at + chunk).arrayBuffer();
    signal?.throwIfAborted();
    crc = updateCrc(crc, new Uint8Array(bytes));
    onVerified?.(at + bytes.byteLength);
  }
  return ~crc >>> 0;
}
