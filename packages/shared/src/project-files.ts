// Each canvas and its versions form one editing unit, even when saved in separate requests.
export function relatedProjectFile(key: string): string | undefined {
  if (key === 'frameout-studio-v1') return 'frameout-studio-checkpoints-v1';
  if (key === 'frameout-studio-checkpoints-v1') return 'frameout-studio-v1';
  const match = /^frameout-(project|checkpoints)-([a-z0-9]{1,40})$/.exec(key);
  if (match) return 'frameout-' + (match[1] === 'project' ? 'checkpoints-' : 'project-') + match[2];
}

export const STORAGE_REVISION = 'x-frameout-revision';
export const RELATED_REVISION = 'x-frameout-related-revision';
