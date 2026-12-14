export type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };

export function layoutPair(a: Size, b: Size, viewport: Size, fit: boolean): [Rect, Rect] {
  function position(image: Size) {
    const scale = fit ? Math.min(viewport.width / image.width, viewport.height / image.height) : 1;
    const width = image.width * scale;
    const height = image.height * scale;
    const left = (viewport.width - width) / 2;
    const top = (viewport.height - height) / 2;
    // At 1:1 keep pixel boundaries integral even for odd dimensions.
    return { width, height, left: fit ? left : Math.floor(left), top: fit ? top : Math.floor(top) };
  }
  return [position(a), position(b)];
}
