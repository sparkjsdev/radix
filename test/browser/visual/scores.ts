const CHANNELS = ["red", "green", "blue", "alpha"] as const;

export interface Scores {
  whole: number;
  tile: number;
  at: [number, number];
  differing: number;
  share: number;
  largest: number;
  channel: (typeof CHANNELS)[number];
}

const psnr = (squares: number, values: number) =>
  squares === 0 ? Infinity : 10 * Math.log10((255 * 255 * values) / squares);

export function score(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
  size = 32,
): Scores {
  if (width % size !== 0 || height % size !== 0) {
    throw new Error(`${width}×${height} is not a whole number of tiles`);
  }

  const across = width / size;
  const tiles = new Float64Array(across * (height / size));
  let differing = 0;
  let largest = 0;
  let channel = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      let squares = 0;
      for (let c = 0; c < 4; c += 1) {
        const d = Math.abs(a[i + c] - b[i + c]);
        squares += d * d;
        if (d > largest) {
          largest = d;
          channel = c;
        }
      }
      if (squares > 0) {
        differing += 1;
      }
      tiles[Math.floor(y / size) * across + Math.floor(x / size)] += squares;
    }
  }

  const worst = tiles.reduce((w, s, t) => (s > tiles[w] ? t : w), 0);
  return {
    whole: psnr(
      tiles.reduce((sum, s) => sum + s, 0),
      width * height * 4,
    ),
    tile: psnr(tiles[worst], size * size * 4),
    at: [(worst % across) * size, Math.floor(worst / across) * size],
    differing,
    share: differing / (width * height),
    largest,
    channel: CHANNELS[channel],
  };
}
