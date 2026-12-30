import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { TrimRange } from './trim-range';

export function useTrimPreview(range: TrimRange) {
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef(0);
  const frame = useRef<number | null>(null);
  const [state, setState] = useState<'ready' | 'playing' | 'paused'>('ready');
  const [problem, setProblem] = useState('');
  function cancel() {
    session.current++;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }
  function stop(resume = false) {
    cancel();
    video.current?.pause();
    setState(resume ? 'paused' : 'ready');
  }
  function failed() {
    stop();
    setProblem(
      msg(
        '无法播放这一段，请检查视频后重试。',
        'Could not play this clip. Check the video and try again.',
      ),
    );
  }
  useEffect(() => {
    const element = video.current;
    return () => {
      cancel();
      element?.pause();
    };
  }, []);
  const toggle = async () => {
    const element = video.current;
    if (!element) return;
    if (state === 'playing') {
      stop(true);
      return;
    }
    const attempt = ++session.current;
    setProblem('');
    setState('playing');
    try {
      if (state !== 'paused' || element.currentTime >= range.end) element.currentTime = range.start;
      await element.play();
    } catch {
      if (session.current === attempt) failed();
      return;
    }
    const tick = () => {
      if (session.current !== attempt) return;
      if (element.ended || element.currentTime >= range.end) stop();
      else frame.current = requestAnimationFrame(tick);
    };
    if (session.current === attempt) frame.current = requestAnimationFrame(tick);
  };
  const pause = () => {
    const element = video.current;
    if (element?.paused && state === 'playing')
      stop(!element.ended && element.currentTime < range.end);
  };
  return { video, toggle, state, stop, pause, failed, problem, setProblem };
}
