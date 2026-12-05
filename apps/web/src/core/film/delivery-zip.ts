import { checksum } from '../project/checksum';

type FileEntry = { name: string; data: Blob };

// ZIP method 0 stores already compressed media directly. Offsets are relative to the archive.
export async function packFiles(files: FileEntry[]) {
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directoryLength = 0;
  if (files.length >= 65535) throw new Error('交接包中的文件数量超出 ZIP 容量');
  for (const file of files) {
    const name = new TextEncoder().encode(file.name);
    const size = file.data.size;
    if (offset + 30 + name.length + size >= 0xffffffff)
      throw new Error('此交接包超过 4 GiB，请分段交付');
    const crc = await checksum(file.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, file.data);
    const item = new DataView(new ArrayBuffer(46));
    item.setUint32(0, 0x02014b50, true);
    item.setUint16(4, 20, true);
    new Uint8Array(item.buffer).set(new Uint8Array(local.buffer, 4, 26), 6);
    item.setUint32(42, offset, true);
    directory.push(item.buffer, name);
    offset += 30 + name.length + size;
    directoryLength += 46 + name.length;
  }
  if (offset + directoryLength + 22 >= 0xffffffff) throw new Error('交接包超过 4 GiB');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directoryLength, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
}
