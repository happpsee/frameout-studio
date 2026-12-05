import { useEffect, useState } from 'react';
import { getMedia } from '../project/media-store';

/** A displayable address for a stored picture, released when it is no longer shown. */
export function useMediaUrl(mediaId?: string): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!mediaId) return setUrl('');
    let live = true;
    let src = '';
    void getMedia(mediaId)
      .catch(() => null)
      .then(blob => {
        if (!live || !blob) return;
        src = URL.createObjectURL(blob);
        setUrl(src);
      });
    return () => {
      live = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [mediaId]);
  return url;
}
