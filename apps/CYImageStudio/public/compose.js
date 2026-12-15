// Image composition. The one place that turns a template plus the user's values into pixels; app.js only wires the
// page to it. Runs in the browser on a 2D canvas context. Kept free of DOM lookups so it can be tested under Node.

export const FONT_STACK = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
const MIN_FONT_SIZE = 12;

/** Largest size ≤ `size` at which `text` fits in `maxWidth`, measured with `measure(text, size)`. */
export function fitFontSize(measure, text, size, maxWidth) {
  let current = size;
  while (current > MIN_FONT_SIZE && measure(text, current) > maxWidth) current -= 2;
  return Math.max(current, MIN_FONT_SIZE);
}

/** Draws `template` at its own canvas size scaled to the context's canvas; `background` is a loaded image or null. */
export function drawTemplate(ctx, template, values, background) {
  const {width, height} = ctx.canvas;
  const scale = Math.min(width / template.canvas.width, height / template.canvas.height);
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.scale(scale, scale);
  if (background) ctx.drawImage(background, 0, 0, template.canvas.width, template.canvas.height);
  for (const layer of template.layers) {
    if (layer.type !== 'text') continue;
    const text = String(values[layer.field] ?? '').trim();
    if (!text) continue;
    const font = size => `${layer.weight || 400} ${size}px ${FONT_STACK}`;
    const size = fitFontSize((t, s) => { ctx.font = font(s); return ctx.measureText(t).width; }, text, layer.size, layer.maxWidth);
    ctx.font = font(size);
    ctx.fillStyle = layer.color || '#000000';
    ctx.textAlign = layer.align || 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, layer.x, layer.y);
  }
  ctx.restore();
}
