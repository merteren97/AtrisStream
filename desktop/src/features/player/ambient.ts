export interface EdgeSample {
  aspect: number;
  // Left/right, then top/bottom. Three RGB stops per edge.
  colors: number[];
}

export function bars(width: number, height: number, aspect: number) {
  if (!(width > 0 && height > 0 && aspect > 0 && Number.isFinite(aspect))) return null;
  const vertical = width / height > aspect;
  const size = Math.floor((vertical ? width - height * aspect : height - width / aspect) / 2);
  return size > 1 ? { vertical, size } : null;
}

export function sampleEdges(data: Uint8ClampedArray) {
  const colors: number[] = [];
  // 12 x 12 pixels. Average 3 x 4 patches to suppress noise and tiny highlights.
  for (let edge = 0; edge < 4; edge++) {
    for (let band = 0; band < 3; band++) {
      const rgb = [0, 0, 0];
      for (let j = 0; j < 12; j++) {
        const along = band * 4 + (j % 4);
        const offset = Math.floor(j / 4);
        const across = edge % 2 ? 11 - offset : offset;
        const pixel = edge < 2 ? along * 12 + across : across * 12 + along;
        for (let c = 0; c < 3; c++) rgb[c] += data[pixel * 4 + c];
      }
      colors.push(...rgb.map(v => Math.round(v / 12)));
    }
  }
  return colors;
}
