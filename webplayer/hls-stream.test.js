const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAudioTracks } = require('./hls-stream');

test('reads the audio tracks of the input, not of the output', () => {
  const log = `Input #0, mpegts, from 'http://proxy/x.ts':
  Program 1
  Stream #0:0[0x100]: Video: h264 (High) ([27][0][0][0] / 0x001B), yuv420p, 1920x1080
  Stream #0:1[0x101](spa): Audio: aac (LC), 48000 Hz, stereo, fltp, 130 kb/s
  Stream #0:2[0x102](eng): Audio: ac3, 48000 Hz, 5.1(side), fltp, 384 kb/s
  Stream #0:3[0x103]: Audio: mp2, 48000 Hz, stereo, fltp
Stream mapping:
  Stream #0:0 -> #0:0 (copy)
Output #0, hls, to 'index.m3u8':
  Stream #0:1(spa): Audio: aac (LC), 48000 Hz, stereo, fltp, 160 kb/s`;
  assert.deepEqual(parseAudioTracks(log), [{ index: 0, language: 'spa' }, { index: 1, language: 'eng' }, { index: 2, language: null }]);
  assert.deepEqual(parseAudioTracks(''), []);
});
