const two = (value: number) => String(value).padStart(2, '0');

/** Minutes and seconds, as the film's length is shown: 00:33. */
export const timeLabel = (seconds: number) =>
  `${two(Math.floor(seconds / 60))}:${two(Math.floor(seconds % 60))}`;

/** To a tenth of a second, as the playhead is shown: 00:20.4. */
export const clockLabel = (seconds: number) =>
  `${two(Math.floor(seconds / 60))}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
