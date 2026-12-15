// okiadpcm.js - songs for NTC's Pcm class on the FM Towns and the X68000: 8-bit unsigned mono PCM
// files turned into 4-bit OKI ADPCM (the low nibble first) at 7812.5 samples a second (or the
// rate --pcmrate names). The FM
// Towns' Pcm class decodes it a frame at a time for the RF5C68; on the X68000 it is the MSM6258's
// own format, sent by the ROM's DMA call. (First written for TIANLONG.)
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node okiadpcm.js --target=towns|x68000 --out=MUSIC.DAT [--rate=12000] [--pcmrate=2] [--volume=1.0] SONG0.PCM [SONG1.PCM ...]
//
//   Any number of songs (Pcm.Play 0 on); - for a song that is not there.                  <--- CHANGED (was 5)
//   --pcmrate=k: the rate the songs are made for, and the program then calls Pcm.Rate k before it   <--- NEW
//   plays: 0 3906, 1 5208, 2 7812.5 (the usual one), 3 10417, 4 15625, 5 20833 samples a second
//   (the X68000 has 0-4, the FM Towns 2-5). A song takes rate / 2 bytes a second. --rate: the files' samples a
//   second. --volume: 1.0 full (TIANLONG's X68000 build used 0.625, to hear the sound effects).
//   MUSIC.DAT: for each song, 5 at least (the song's place from the start, its bytes: 32 bits each, the target's byte
//   order; 0 0 for none), then the songs. About 3.9K a second: a 1232K floppy holds 5 minutes
//   less the program.
'use strict';
const fs = require('fs');
const opt = { target: '', out: '', rate: '12000', volume: '1', pcmrate: '2' };
const files = [];
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z]+)=(.*)$/.exec(a);
  if (m) opt[m[1]] = m[2]; else files.push(a);
}
if ((opt.target !== 'towns' && opt.target !== 'x68000') || !opt.out || files.length < 1) {
  console.error('usage: node okiadpcm.js --target=towns|x68000 --out=MUSIC.DAT [--rate=12000] [--pcmrate=2] [--volume=1.0] SONG0.PCM [SONG1.PCM ...]');
  process.exit(1);
}
const RATE_IN = Number(opt.rate);
// Pcm.Rate's k: the MSM6258's five rates (15625 x 1/4, 1/3, 1/2, 2/3, 1) and the RF5C68's own 20833   <--- CHANGED (was 7.8 kHz only)
const RATES = [15625 / 4, 15625 / 3, 15625 / 2, 15625 * 2 / 3, 15625, 8000000 / 384];
const PCMRATE = Number(opt.pcmrate);
if (!(PCMRATE >= (opt.target === 'towns' ? 2 : 0) && PCMRATE <= (opt.target === 'towns' ? 5 : 4)) || PCMRATE !== Math.floor(PCMRATE)) {
  console.error('--pcmrate: ' + (opt.target === 'towns' ? '2-5 on the FM Towns' : '0-4 on the X68000'));
  process.exit(1);
}
const RATE_OUT = RATES[PCMRATE];
const VOLUME = Number(opt.volume);
const STEPS = [16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130,
  143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552];
const ADJ = [-1, -1, -1, -1, 2, 4, 6, 8];

function resample(src) {
  const n = src.length;
  const f = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = src[Math.max(0, i - 1)], b = src[i], c = src[Math.min(n - 1, i + 1)];
    f[i] = ((a + 2 * b + c) / 4 - 128) * 16 * VOLUME;          // 12 bits
  }
  const m = Math.floor(n * RATE_OUT / RATE_IN);
  const out = new Float64Array(m);
  const step = RATE_IN / RATE_OUT;
  for (let j = 0; j < m; j++) {
    const x = j * step, i = Math.floor(x), t = x - i;
    out[j] = i + 1 < n ? f[i] * (1 - t) + f[i + 1] * t : f[n - 1];
  }
  return out;
}

function encode(s) {
  // OKI ADPCM: each nibble the sign and three bits of the difference in steps; the decoder's
  // value and step followed exactly
  const out = new Uint8Array(Math.ceil(s.length / 2));
  let v = 0, idx = 0;
  for (let i = 0; i < s.length; i++) {
    const step = STEPS[idx];
    let d = Math.round(s[i]) - v;
    let n = 0;
    if (d < 0) { n = 8; d = -d; }
    let diff = step >> 3;
    if (d >= step) { n |= 4; d -= step; diff += step; }
    if (d >= step >> 1) { n |= 2; d -= step >> 1; diff += step >> 1; }
    if (d >= step >> 2) { n |= 1; diff += step >> 2; }
    v += (n & 8) ? -diff : diff;
    if (v > 2047) v = 2047;
    if (v < -2048) v = -2048;
    idx += ADJ[n & 7];
    if (idx < 0) idx = 0;
    if (idx > 48) idx = 48;
    if (i & 1) out[i >> 1] |= n << 4; else out[i >> 1] = n;
  }
  return out;
}

const head = Buffer.alloc(Math.max(5, files.length) * 8, 0);      // <--- CHANGED (was 5 songs)
const parts = [];
let off = head.length;
files.forEach(function(f, n) {
  if (f === '-') return;
  const src = fs.readFileSync(f);
  const d = Buffer.from(encode(resample(src)));
  if (opt.target === 'towns') { head.writeUInt32LE(off, n * 8); head.writeUInt32LE(d.length, n * 8 + 4); }
  else { head.writeUInt32BE(off, n * 8); head.writeUInt32BE(d.length, n * 8 + 4); }
  parts.push(d);
  off += d.length;
  console.log('song ' + n + ' (' + f + '): ' + (src.length / RATE_IN).toFixed(1) + ' s, ' + d.length + ' bytes');
});
fs.writeFileSync(opt.out, Buffer.concat([head].concat(parts)));
console.log(opt.out + ': ' + off + ' bytes, ' + RATE_OUT.toFixed(1) + ' samples a second' + (PCMRATE !== 2 ? ' (the program: Pcm.Rate ' + PCMRATE + ')' : ''));
