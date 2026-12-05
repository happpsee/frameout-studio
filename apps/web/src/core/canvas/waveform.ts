// A sound file drawn as a picture, so an audio card has something to show on the canvas.

/** The picture is twice a card's media box, like the other thumbnails. */
const WIDTH = 540;
const HEIGHT = 308;
const BAR = 3;
const GAP = 2;

/** The loudest sample (0–1) in each of `count` equal stretches of the sound. */
export function peaks(samples: Float32Array, count: number): number[] {
  const size = Math.max(1, Math.ceil(samples.length / count));
  return Array.from({ length: count }, (_, column) => {
    let peak = 0;
    const end = Math.min(samples.length, (column + 1) * size);
    for (let i = column * size; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
    return peak;
  });
}

/** The waveform of the sound at `src` as an image URL, with the sound's length in seconds. */
export async function waveform(src: string): Promise<{ src: string; duration: number } | null> {
  const encoded = await (await fetch(src)).arrayBuffer();
  const sound = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(encoded);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#9a9a9a';
  const values = peaks(sound.getChannelData(0), Math.floor(WIDTH / (BAR + GAP)));
  const loudest = Math.max(...values, 0.05);
  values.forEach((value, column) => {
    // Quiet recordings still fill the card: bars are scaled to the loudest moment.
    const height = Math.max(2, (value / loudest) * HEIGHT * 0.8);
    context.fillRect(column * (BAR + GAP), (HEIGHT - height) / 2, BAR, height);
  });
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp'));
  return blob && { src: URL.createObjectURL(blob), duration: sound.duration };
}
