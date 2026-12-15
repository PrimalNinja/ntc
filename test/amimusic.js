#!/usr/bin/env node
// amimusic.js - an Amiga music disc for NTC's MusicDisc class (platform amiga): a track disc - no
// file system - with a header on track 0 and the songs' samples on the tracks after it.
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node amimusic.js --out=GAME_2.adf --set=GAME --disc=2 --song=0=title.wav [--song=1=tune.pcm,12000] ...
//                    [--rate=N] [--max=28000] [--vol=64]
//
// A song: a WAV file (PCM, 8 or 16 bits, mono or stereo: made mono), or raw 8-bit unsigned samples
// (path,rate: the rate they are at). --song=N=...: the song's number (0-255): the game asks for it
// by that (MusicDisc.Play N). Up to 8 songs on a disc.
// The rate: by default the highest the disc holds all its songs at (whole), up to --max (Paula's
// period at least 124); --rate=N sets it. The samples are filtered (a windowed sinc, cut below
// half the new rate) and resampled to it, signed 8 bits, peaks kept below 127.
//
// The disc (901120 bytes: 160 tracks of 11 sectors of 512 bytes; track t = cylinder t / 2, side
// t and 1):
//   track 0, sector 0: the header - "NTCM", the version (1), the set's mark (a word: the set's
//     name hashed, the same as MusicDisc.Mark(name)), this disc's number, the songs on it; then
//     for each song 8 words: its number, Paula's period (PAL), its first track, its tracks, its
//     volume (0-64), the track (from its first) it goes round to, the bytes in its last track,
//     0; then the set's name (32 bytes)
//   tracks 1-159: the songs' samples, each from the start of a track, a track (5632 bytes) after
//     another
'use strict';
const fs = require('fs');
const TRACK = 5632, TRACKS = 160, PAL = 3546895;
const opt = { max: 28000, vol: 64, songs: [] };
for (const a of process.argv.slice(2)) {
  let m;
  if ((m = a.match(/^--song=(\d+)=(.*)$/))) opt.songs.push({ n: +m[1], spec: m[2] });
  else if ((m = a.match(/^--([a-z]+)=(.*)$/))) opt[m[1]] = m[2];
}
if (!opt.out || !opt.set || !opt.songs.length) {
  console.log('amimusic.js --out=GAME_2.adf --set=GAME --disc=2 --song=0=title.wav [--song=1=tune.pcm,12000] [--rate=N] [--max=28000] [--vol=64]');
  process.exit(1);
}
if (opt.songs.length > 8) { console.error('ERR 8 songs a disc at most'); process.exit(1); }

function mark(name) {
  let h = 0;
  for (const c of name.toUpperCase()) h = (h * 31 + c.charCodeAt(0)) & 0xFFFF;
  return h || 1;
}

function load(spec) {
  const [file, rate] = spec.split(',');
  const b = fs.readFileSync(file);
  if (b.slice(0, 4).toString() === 'RIFF') {
    let p = 12, fmt = null, data = null;
    while (p + 8 <= b.length) {
      const id = b.slice(p, p + 4).toString(), n = b.readUInt32LE(p + 4);
      if (id === 'fmt ') fmt = { ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
      if (id === 'data') data = b.slice(p + 8, p + 8 + n);
      p += 8 + n + (n & 1);
    }
    if (!fmt || !data) throw new Error(file + ': not a PCM WAV');
    const bps = fmt.bits / 8, n = Math.floor(data.length / (bps * fmt.ch));
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < fmt.ch; c++) {
        const o = (i * fmt.ch + c) * bps;
        s += fmt.bits === 8 ? (data[o] - 128) / 128 : data.readInt16LE(o) / 32768;
      }
      out[i] = s / fmt.ch;
    }
    return { s: out, rate: fmt.rate };
  }
  if (!rate) throw new Error(file + ': raw samples want their rate (path,rate)');
  const out = new Float64Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = (b[i] - 128) / 128;
  return { s: out, rate: +rate };
}

// resample: a windowed sinc low pass at the lower of the two rates' halves
function resample(src, from, to) {
  const n = Math.floor(src.length * to / from);
  const out = new Float64Array(n);
  const fc = Math.min(1, to / from) * 0.92;     // the cut, as a part of the source's half rate
  const W = 16;                                // taps each side (in the source's samples, scaled)
  const span = Math.ceil(W / fc);
  for (let i = 0; i < n; i++) {
    const t = i * from / to, c = Math.floor(t);
    let acc = 0, wsum = 0;
    for (let k = c - span + 1; k <= c + span; k++) {
      if (k < 0 || k >= src.length) continue;
      const x = (t - k) * fc;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const win = 0.5 + 0.5 * Math.cos(Math.PI * (t - k) / (span + 1));
      const w = sinc * win;
      acc += src[k] * w;
      wsum += w;
    }
    out[i] = wsum ? acc / wsum : 0;
  }
  return out;
}

const songs = opt.songs.map(s => Object.assign(s, load(s.spec)));
const secs = songs.reduce((a, s) => a + s.s.length / s.rate, 0);
const room = (TRACKS - 1) * TRACK - songs.length * TRACK;   // (each song's last track may be part used)
let rate = opt.rate ? +opt.rate : Math.min(+opt.max, Math.floor(room / secs));
let period = Math.max(124, Math.round(PAL / rate));
rate = PAL / period;
const adf = Buffer.alloc(TRACKS * TRACK);
const head = Buffer.alloc(512);
head.write('NTCM', 0);
head.writeUInt16BE(1, 4);
head.writeUInt16BE(mark(opt.set), 6);
head.writeUInt16BE(+(opt.disc || 2), 8);
head.writeUInt16BE(songs.length, 10);
let track = 1;
songs.forEach((s, i) => {
  const r = resample(s.s, s.rate, rate);
  let peak = 0;
  for (const v of r) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0.99 ? 0.99 / peak : 1;
  let bytes = r.length & ~1;
  const ntr = Math.ceil(bytes / TRACK);
  if (track + ntr > TRACKS) { console.error('ERR the songs do not fit at ' + Math.round(rate) + ' Hz'); process.exit(1); }
  for (let j = 0; j < bytes; j++) adf[track * TRACK + j] = Math.round(r[j] * g * 127) & 255;
  const last = bytes - (ntr - 1) * TRACK;
  const o = 12 + i * 16;
  head.writeUInt16BE(s.n, o);
  head.writeUInt16BE(period, o + 2);
  head.writeUInt16BE(track, o + 4);
  head.writeUInt16BE(ntr, o + 6);
  head.writeUInt16BE(+opt.vol, o + 8);
  head.writeUInt16BE(0, o + 10);
  head.writeUInt16BE(last, o + 12);
  console.log(opt.out + ': song ' + s.n + ' ' + (bytes / rate).toFixed(1) + ' s, tracks ' + track + '-' + (track + ntr - 1));
  track += ntr;
});
head.write(opt.set.toUpperCase().slice(0, 31), 12 + 8 * 16);
head.copy(adf, 0);
fs.writeFileSync(opt.out, adf);
console.log(opt.out + ': ' + Math.round(rate) + ' Hz (period ' + period + '), ' + track + ' of ' + TRACKS + ' tracks, set ' + opt.set.toUpperCase() + ' (mark ' + mark(opt.set) + ')');
