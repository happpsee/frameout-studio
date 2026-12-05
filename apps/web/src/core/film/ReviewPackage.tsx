import { msg } from '../../i18n';
import { useState } from 'react';
import { downloadFile } from '../../ui/download-file';
import { packFiles } from './delivery-zip';
import type { PlannedShot } from './film-plan';
import { cutFrames } from './export-geometry';
import { timeLabel } from './time-label';
import viewer from './review-player.html?raw';
import script from './review-player.js?raw';

const html = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/** Share only the rendered movie, project title, shot ids and cut times. */
export function reviewPage(title: string, shots: PlannedShot[]) {
  const cuts = cutFrames(shots, 30);
  const options = shots
    .map((shot, index) => {
      if (!shot.shotId) throw Error('镜头缺少标识，请重新打开成片');
      const start = cuts[index].start / 30;
      return (
        '<option data-at="' +
        start +
        '" value="' +
        html(shot.shotId) +
        '">镜头 ' +
        (index + 1) +
        ' · ' +
        timeLabel(start) +
        '</option>'
      );
    })
    .join('');
  const parts: Record<string, string> = {
    __TITLE__: html(title),
    __OPTIONS__: options,
    __PLAYER__: script,
  };
  return viewer.replace(/__TITLE__|__OPTIONS__|__PLAYER__/g, placeholder => parts[placeholder]);
}

export default function ReviewPackage({
  blob,
  shots,
  title,
}: {
  blob: Blob;
  shots: PlannedShot[];
  title: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function download() {
    setBusy(true);
    try {
      const file = await packFiles([
        { name: 'film.mp4', data: blob },
        { name: 'review.html', data: new Blob([reviewPage(title, shots)], { type: 'text/html' }) },
      ]);
      downloadFile(file, title + '-审片.zip');
      setMessage('解压后打开 review.html 可逐镜审阅，收到意见 JSON 后在「审片意见」里合并。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '审片包下载失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        className="fo-text-button"
        disabled={busy}
        onClick={() => void download()}
      >
        {busy
          ? msg('正在打包…', 'Packaging…')
          : msg('下载只读审片包', 'Download screening package')}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
