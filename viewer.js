/*
 * Recollect photo-in-link viewer. Everything happens on the phone; nothing is fetched.
 *
 * Link format:  https://<host>/<path>/#<base64url payload>
 *
 * payload[0] = type
 *   0x01  image file: the rest is a JPEG / PNG / WebP file (browser decodes it)
 *   0x02  e-ink bitmap:
 *           [1..2] width  u16 LE
 *           [3..4] height u16 LE
 *           [5]    bit7 = deflate-raw compressed, bits0-6 = palette id
 *                    0 = black/white, 1 bit/px, bit 1 = white (SSD1681 framebuffer layout)
 *                    1 = black/white/yellow/red, 2 bit/px: 0=black 1=white 2=yellow 3=red
 *                    2 = Spectra 6, 4 bit/px: 0=black 1=white 2=yellow 3=red 4=blue 5=green
 *           [6..]  pixels, row-major, MSB first, each row padded to a whole byte
 */
'use strict';

const PALETTES = {
  0: { bpp: 1, colors: [[26, 26, 26], [244, 241, 234]] },
  1: { bpp: 2, colors: [[26, 26, 26], [244, 241, 234], [232, 185, 35], [200, 53, 43]] },
  2: { bpp: 4, colors: [[25, 30, 33], [232, 232, 232], [239, 222, 68], [178, 19, 24], [33, 87, 186], [18, 95, 32]] },
};

const $ = (id) => document.getElementById(id);
const t0 = performance.now();

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('browser lacks DecompressionStream');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function sniffMime(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'image/webp';
  return 'application/octet-stream';
}

/** Decode an e-ink bitmap into a canvas at native resolution. */
async function decodeBitmap(p) {
  const w = p[1] | (p[2] << 8);
  const h = p[3] | (p[4] << 8);
  const pal = PALETTES[p[5] & 0x7f];
  if (!pal || !w || !h || w > 2000 || h > 2000) throw new Error(`bad header ${w}x${h} pal=${p[5]}`);
  let px = p.subarray(6);
  if (p[5] & 0x80) px = await inflateRaw(px);

  const stride = Math.ceil((w * pal.bpp) / 8);
  if (px.length < stride * h) throw new Error(`truncated: ${px.length}/${stride * h} bytes`);

  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const mask = (1 << pal.bpp) - 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bit = x * pal.bpp;
      const v = (px[y * stride + (bit >> 3)] >> (8 - pal.bpp - (bit & 7))) & mask;
      const [r, g, b] = pal.colors[v];
      const o = (y * w + x) * 4;
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { source: c, w, h, crisp: true, label: `${w}×${h} ${pal.bpp}bpp${p[5] & 0x80 ? ' deflate' : ''}` };
}

async function decodeFile(p) {
  const bytes = p.subarray(1);
  const mime = sniffMime(bytes);
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  return { source: bmp, w: bmp.width, h: bmp.height, crisp: false, label: `${bmp.width}×${bmp.height} ${mime.split('/')[1]}` };
}

/** Lay the picture out like an instant print: thin sides, wide bottom margin. */
function renderPrint({ source, w, h, crisp }) {
  const target = 1080; // long side of the photo area in the saved file
  const scale = crisp ? Math.max(1, Math.floor(target / Math.max(w, h))) : target / Math.max(w, h);
  const pw = Math.round(w * scale), ph = Math.round(h * scale);
  const side = Math.round(pw * 0.06), bottom = Math.round(pw * 0.24);
  const c = document.createElement('canvas');
  c.width = pw + side * 2; c.height = ph + side + bottom;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = !crisp;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, side, side, pw, ph);
  return c;
}

const toBlob = (canvas) => new Promise((res) => canvas.toBlob(res, 'image/png'));

async function main() {
  const frag = location.hash.slice(1);
  if (!frag) { $('empty').hidden = false; return; }

  let decoded, payload;
  try {
    payload = b64urlToBytes(frag);
    if (payload[0] === 0x01) decoded = await decodeFile(payload);
    else if (payload[0] === 0x02) decoded = await decodeBitmap(payload);
    else throw new Error(`unknown type 0x${(payload[0] ?? 0).toString(16)}`);
  } catch (e) {
    $('error').hidden = false;
    $('errdetail').textContent = `${e.message} (${frag.length} chars)`;
    return;
  }

  const blob = await toBlob(renderPrint(decoded));
  const file = new File([blob], `recollect-${Date.now()}.png`, { type: 'image/png' });
  $('photo').src = URL.createObjectURL(blob);
  $('print').hidden = false;
  $('actions').hidden = false;
  $('stats').textContent =
    `${payload.length} B in link · ${decoded.label} · ${Math.round(performance.now() - t0)} ms · nothing uploaded`;

  // Drop the photo from the address bar / this history entry once it's on screen.
  history.replaceState(null, '', location.pathname + location.search);

  const canShareFiles = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  $('save').onclick = async () => {
    if (canShareFiles) {
      try {
        await navigator.share({ files: [file] });
        $('status').textContent = 'Saved ✓';
      } catch (e) {
        if (e.name !== 'AbortError') $('hint').hidden = false;
      }
    } else {
      // Desktop / no Web Share: plain download.
      const a = document.createElement('a');
      a.href = $('photo').src; a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove();
    }
  };
  if (!canShareFiles && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
    $('save').hidden = true;
    $('hint').hidden = false;
  }
}

main();
