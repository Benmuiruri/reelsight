/** Gray pictures of one size, each row by row, one byte per pixel. */
export interface GrayFrames {
  width: number;
  height: number;
  pictures: Uint8Array[];
}

export interface Point {
  x: number;
  y: number;
}

const BRIGHTNESS_STEP = 10;

/** For each pair of neighbouring pictures: the share of pixels that changed, and where. */
export function motionEnergy({ width, height, pictures }: GrayFrames): {
  energy: number[];
  centres: (Point | null)[];
} {
  const energy: number[] = [];
  const centres: (Point | null)[] = [];
  pictures.slice(1).forEach((picture, step) => {
    const before = pictures[step] ?? picture;
    let changed = 0;
    let columns = 0;
    let rows = 0;
    picture.forEach((brightness, pixel) => {
      if (
        Math.abs(brightness - (before[pixel] ?? brightness)) <= BRIGHTNESS_STEP
      )
        return;
      changed++;
      columns += pixel % width;
      rows += Math.floor(pixel / width);
    });
    energy.push(changed / picture.length);
    // Measured from the middle of each pixel, so a change of the whole picture lands on 0.5, 0.5.
    centres.push(
      changed === 0
        ? null
        : {
            x: (columns / changed + 0.5) / width,
            y: (rows / changed + 0.5) / height,
          },
    );
  });
  return { energy, centres };
}
