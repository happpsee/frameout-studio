export type EagleAsset = {
  id: string;
  name: string;
  tags: string[];
  folders: string[];
  file: File;
  thumbnail?: File;
  type: string;
};
const mimeTypes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
};
const strings = (input: unknown): string[] =>
  Array.isArray(input) ? input.filter((v): v is string => typeof v === 'string') : [];
type Folder = { id?: unknown; name?: unknown; children?: unknown };
function folderNames(root: unknown) {
  const names = new Map<string, string>();
  function visit(value: unknown, parent: string) {
    if (!Array.isArray(value)) return;
    for (const folder of value as Folder[]) {
      if (typeof folder?.id !== 'string' || typeof folder.name !== 'string') continue;
      const path = parent ? parent + ' / ' + folder.name : folder.name;
      names.set(folder.id, path);
      visit(folder.children, path);
    }
  }
  visit(root, '');
  return names;
}
async function metadata(file?: File) {
  if (!file || file.size > 8 * 1024 * 1024) return null;
  try {
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}
export async function indexEagle(files: File[]): Promise<EagleAsset[]> {
  const groups = new Map<string, File[]>();
  let rootFile: File | undefined;
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    if (parts.length === 2 && parts[1] === 'metadata.json') rootFile = file;
    const [images, dir] = parts.slice(-3);
    if (images !== 'images' || !dir?.endsWith('.info') || parts.length > 4) continue;
    const id = dir.slice(0, -5);
    const group = groups.get(id) ?? [];
    group.push(file);
    groups.set(id, group);
  }
  if (!groups.size) throw new Error('请选择含 images 文件夹的 Eagle 素材库（.library）。');
  const folders = folderNames((await metadata(rootFile))?.folders);
  const assets: EagleAsset[] = [];
  const all = [...groups];
  for (let offset = 0; offset < all.length; offset += 24) {
    const batch = await Promise.all(
      all.slice(offset, offset + 24).map(async ([id, files]) => {
        const info = await metadata(files.find(f => f.name === 'metadata.json'));
        if (!info || typeof info.name !== 'string' || info.isDeleted || info.deleted) return;
        const ext = String(info.ext ?? '').toLowerCase();
        const matches = files.filter(f => mimeTypes[f.name.split('.').at(-1)!.toLowerCase()]);
        const exact = matches.find(
          f => f.name.toLowerCase() === (info.name + '.' + ext).toLowerCase(),
        );
        const thumbnail = matches.find(
          f => f !== exact && /_thumbnail\.(png|jpe?g|webp|gif)$/i.test(f.name),
        );
        const candidates = matches.filter(
          f => f !== thumbnail && !/_thumbnail\.[^.]+$/i.test(f.name),
        );
        const file = exact ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (!file) return;
        return {
          id,
          name: info.name,
          tags: strings(info.tags),
          folders: strings(info.folders).map(id => folders.get(id) ?? id),
          file,
          thumbnail,
          type: mimeTypes[file.name.split('.').at(-1)!.toLowerCase()],
        };
      }),
    );
    for (const item of batch) if (item) assets.push(item);
  }
  return assets.sort((a, b) => a.name.localeCompare(b.name));
}
export const filterEagle = (assets: EagleAsset[], query: string) => {
  const needle = query.toLocaleLowerCase().trim();
  return assets.filter(asset =>
    [asset.name, ...asset.tags, ...asset.folders].some(text =>
      text.toLocaleLowerCase().includes(needle),
    ),
  );
};
