import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PageAssembler,
  decodeFeatureSet,
  decodeFirmware,
  decodeInput,
  decodeOutputPage,
  decodeSerial,
  encodeBrightness,
  encodeEncoderPressInput,
  encodeEncoderRotateInput,
  encodeFirmwareReply,
  encodeKeyImagePages,
  encodeKeysInput,
  encodeLcdPages,
  encodeSerialReply,
  encodeSleepDelay,
  encodeTouchInput,
} from '../src/protocol/reports.ts';
import { pageDirToUuid, uuidToPageDir } from '../src/protocol/elgato-ids.ts';
import { modelByProductId } from '../src/protocol/models.ts';

test('feature reports match their wire-format fixtures', () => {
  assert.deepEqual([...encodeBrightness(55).subarray(0, 4)], [0x03, 0x08, 55, 0]);
  assert.equal(encodeBrightness(55).length, 32);
  assert.deepEqual([...encodeSleepDelay(0x01020304).subarray(0, 6)], [0x03, 0x0d, 4, 3, 2, 1]);
  assert.deepEqual(decodeFeatureSet(encodeBrightness(150)), { cmd: 'brightness', percent: 100 });
  assert.deepEqual(decodeFeatureSet(encodeSleepDelay(300)), { cmd: 'sleepDelay', seconds: 300 });
});

test('key image paging: header 02 07 key last lenLE pageLE, 1016-byte chunks', () => {
  const img = new Uint8Array(2500).map((_, i) => i & 0xff);
  const pages = encodeKeyImagePages(5, img);
  assert.equal(pages.length, 3);
  assert.deepEqual([...pages[0]!.subarray(0, 8)], [0x02, 0x07, 5, 0, 0xf8, 0x03, 0, 0]);
  assert.deepEqual([...pages[2]!.subarray(0, 8)], [0x02, 0x07, 5, 1, 2500 - 2032 & 0xff, (2500 - 2032) >> 8, 2, 0]);
  const asm = new PageAssembler();
  let out = null;
  for (const p of pages) out = asm.push(decodeOutputPage(p));
  assert.ok(out && out.target === 'key');
  assert.equal(out.key, 5);
  assert.deepEqual(out.image, img);
});

test('LCD paging: 16-byte header with x,y,w,h,last,page,len', () => {
  const img = new Uint8Array(1500).fill(7);
  const pages = encodeLcdPages({ x: 200, y: 0, width: 200, height: 100 }, img);
  assert.equal(pages.length, 2);
  assert.deepEqual([...pages[0]!.subarray(0, 16)], [0x02, 0x0c, 200, 0, 0, 0, 200, 0, 100, 0, 0, 0, 0, 0xf0, 0x03, 0]);
  const p1 = decodeOutputPage(pages[1]!);
  assert.equal(p1.cmd, 'lcd');
  if (p1.cmd === 'lcd') {
    assert.equal(p1.last, true);
    assert.equal(p1.page, 1);
    assert.equal(p1.data.length, 1500 - 1008);
  }
});

test('input reports round-trip', () => {
  const k = decodeInput(encodeKeysInput([false, true, false, false, false, false, false, true]), 8, 4);
  assert.deepEqual(k, { kind: 'keys', states: [false, true, false, false, false, false, false, true] });
  assert.deepEqual(decodeInput(encodeEncoderRotateInput([0, -3, 2, 0]), 8, 4), { kind: 'encoderRotate', deltas: [0, -3, 2, 0] });
  assert.deepEqual(decodeInput(encodeEncoderPressInput([true, false, false, false]), 8, 4), {
    kind: 'encoderPress',
    states: [true, false, false, false],
  });
  assert.deepEqual(decodeInput(encodeTouchInput('swipe', 10, 50, 700, 60), 8, 4), {
    kind: 'touch', type: 'swipe', x: 10, y: 50, x2: 700, y2: 60,
  });
  assert.deepEqual(decodeInput(encodeTouchInput('long', 410, 30), 8, 4), { kind: 'touch', type: 'long', x: 410, y: 30 });
});

test('Neo raw input uses eight ordered keys followed by two touch points', () => {
  // Independent of encodeKeysInput: the layout used by rust-elgato-streamdeck's
  // read_input/read_button_states is [report id, type, length LE16, 10 states].
  const report = Uint8Array.from([0x01, 0x00, 0x0a, 0x00, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0]);
  assert.deepEqual(decodeInput(report, 10, 0), {
    kind: 'keys', states: [false, true, false, false, false, false, false, true, true, false],
  });
});

test('partial input snapshots are unknown rather than fabricated releases or coordinates', () => {
  for (const report of [
    Uint8Array.from([0x01, 0x00]),
    Uint8Array.from([0x01, 0x00, 0x0a, 0x00, 1]),
    Uint8Array.from([0x01, 0x02, 0x0e, 0x00, 1]),
    Uint8Array.from([0x01, 0x02, 0x0e, 0x00, 3, 0, 10, 0, 20, 0]),
    Uint8Array.from([0x01, 0x03, 0x05, 0x00, 0, 1]),
  ]) {
    assert.equal(decodeInput(report, 10, 4).kind, 'unknown');
  }
});

test('firmware and serial replies', () => {
  assert.equal(decodeFirmware(encodeFirmwareReply('1.05.009')), '1.05.009');
  assert.equal(decodeSerial(encodeSerialReply('TEST-NEO-001')), 'TEST-NEO-001');
});

test('Elgato page-directory id codec matches synthetic UUID vectors', () => {
  const vectors = [
    ['12345678-9abc-4def-8123-456789abcdef', '28Q5CV4QNH6VW0938LJOJAVDTSZ'],
    ['00000000-0000-4000-8000-000000000001', '00000000010010000000000004Z'],
  ] as const;
  for (const [uuid, directory] of vectors) {
    assert.equal(pageDirToUuid(directory), uuid);
    assert.equal(uuidToPageDir(uuid), directory);
  }
  // Version 3 profiles use the UUID itself, in upper case.
  assert.equal(pageDirToUuid('12345678-9ABC-4DEF-8123-456789ABCDEF'), '12345678-9abc-4def-8123-456789abcdef');
  assert.equal(pageDirToUuid('not-a-page'), null);
});

test('model table', () => {
  assert.equal(modelByProductId(0x0084)?.codename, '20GBD9901');
  assert.equal(modelByProductId(0x0084)?.lcd?.width, 800);
});

test('Neo info bar paging matches rust-elgato-streamdeck write_lcd_fill', async () => {
  const { encodeInfoBarPages } = await import('../src/protocol/reports.ts');
  const img = new Uint8Array(1500).fill(1);
  const p = encodeInfoBarPages(img);
  assert.equal(p.length, 2);
  assert.deepEqual([...p[0]!.subarray(0, 8)], [0x02, 0x0b, 0, 0, 0xf8, 0x03, 0, 0]);
  assert.deepEqual([...p[1]!.subarray(0, 8)], [0x02, 0x0b, 0, 1, (1500 - 1016) & 0xff, (1500 - 1016) >> 8, 1, 0]);
});

test('gen-1 reports match what a Stream Deck Module 6 sends and accepts', async () => {
  const g = await import('../src/protocol/gen1.ts');
  const { modelByProductId, modelByCodename } = await import('../src/protocol/models.ts');
  const model = modelByProductId(0x00b8)!;
  assert.equal(model.id, 'module6');
  assert.equal(model.supported, true);
  assert.equal(modelByCodename('20GAI9901')?.id, 'module6');

  assert.deepEqual([...g.encodeGen1Brightness(70)], [0x05, 0x55, 0xaa, 0xd1, 0x01, 70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...g.encodeGen1Reset().subarray(0, 3)], [0x0b, 0x63, 0]);
  // Captured from the device: report 0x03, serial from byte 5.
  const serial = new Uint8Array(32);
  serial.set([0x03, 0, 0, 0, 0, ...Buffer.from('AB3LA5411IA7EU')]);
  assert.equal(g.decodeGen1Text(serial), 'AB3LA5411IA7EU');

  const pages = g.encodeGen1KeyImagePages(2, new Uint8Array(1008 + 5).fill(7));
  assert.equal(pages.length, 2);
  assert.deepEqual([...pages[0]!.subarray(0, 6)], [0x02, 0x01, 0, 0, 0, 3]);
  assert.deepEqual([...pages[1]!.subarray(0, 6)], [0x02, 0x01, 1, 0, 1, 3]);
  assert.equal(pages[1]![16 + 4], 7);
  assert.equal(pages[1]![16 + 5], 0);

  assert.deepEqual(g.decodeGen1Keys(Uint8Array.from([1, 0, 1, 0, 0, 0, 1, 0]), 6), [false, true, false, false, false, true]);
  assert.equal(g.decodeGen1Keys(Uint8Array.from([1, 0, 1]), 6), null);

  // One red pixel at the upright top-right corner lands where the device's rotation expects it.
  const n = model.keyImage.width;
  const rgba = new Uint8Array(n * n * 4);
  rgba.set([255, 0, 0, 255], (n - 1) * 4);
  const bmp = g.encodeGen1Bmp(rgba, model.keyImage);
  assert.equal(bmp.length, 54 + n * n * 3);
  assert.equal(String.fromCharCode(bmp[0]!, bmp[1]!), 'BM');
  const red: number[] = [];
  for (let i = 54; i < bmp.length; i += 3) if (bmp[i + 2] === 255) red.push((i - 54) / 3);
  // Stored transposed (x = 0, y = n - 1), and BMP rows run bottom-up, so it is the first pixel.
  assert.deepEqual(red, [0]);
});

test('a gen-1 USB device is driven with gen-1 reports; a simulator of it keeps the gen-2 format', async () => {
  const { StreamDeckDevice } = await import('../src/device/streamdeck.ts');
  const { modelById } = await import('../src/protocol/models.ts');
  const model = modelById('module6')!;
  const features: number[][] = [];
  const writes: number[][] = [];
  let onData: (d: Uint8Array) => void = () => {};
  const transport = {
    info: { path: 'usb-test', vendorId: 0x0fd9, productId: 0x00b8, kind: 'usb' as const },
    async write(d: Uint8Array) { writes.push([...d.subarray(0, 6)]); },
    async sendFeatureReport(d: Uint8Array) { features.push([...d.subarray(0, 6)]); },
    async getFeatureReport(id: number, length: number) {
      const b = new Uint8Array(length);
      b.set([id, 0, 0, 0, 0, ...Buffer.from(id === 3 ? 'SERIAL00000014' : '3.04.000')]);
      return b;
    },
    onData(cb: (d: Uint8Array) => void) { onData = cb; },
    onError() {},
    async close() {},
  };
  const dev = new StreamDeckDevice(transport, model);
  await dev.open();
  assert.equal(dev.gen1, true);
  assert.equal(dev.serial, 'SERIAL00000014');
  assert.equal(dev.firmware, '3.04.000');
  await dev.setBrightness(40);
  await dev.setSleepDelay(60);
  await dev.setKeyImage(5, new Uint8Array(10));
  assert.deepEqual(features, [[0x05, 0x55, 0xaa, 0xd1, 0x01, 40]]);
  assert.deepEqual(writes, [[0x02, 0x01, 0, 0, 1, 6]]);
  const seen: string[] = [];
  dev.on('keyDown', (k) => seen.push(`down${k}`));
  dev.on('keyUp', (k) => seen.push(`up${k}`));
  onData(Uint8Array.from([1, 0, 0, 0, 1, 0, 0]));
  onData(Uint8Array.from([1, 0, 0, 0, 0, 0, 0]));
  // A virtual press from the editor arrives in the gen-2 layout.
  dev.injectInput(encodeKeysInput([true, false, false, false, false, false]));
  assert.deepEqual(seen, ['down3', 'up3', 'down0']);
  await dev.close();
});

test('closing a device settles queued uploads; a Pedal gets no key images', async () => {
  const { StreamDeckDevice } = await import('../src/device/streamdeck.ts');
  const { modelById } = await import('../src/protocol/models.ts');
  const { summarizeGen1Report, encodeGen1Brightness, encodeGen1KeyImagePages } = await import('../src/protocol/gen1.ts');
  let release: () => void = () => {};
  let writes = 0;
  const transport = (productId: number) => ({
    info: { path: 'usb-test', vendorId: 0x0fd9, productId, kind: 'usb' as const },
    async write() { writes++; await new Promise<void>((r) => (release = r)); },
    async sendFeatureReport() {},
    async getFeatureReport(_id: number, length: number) { return new Uint8Array(length); },
    onData() {}, onError() {}, async close() {},
  });
  const deck = new StreamDeckDevice(transport(0x0080), modelById('mk2')!);
  const first = deck.setKeyImage(0, new Uint8Array(10));
  const queued = deck.setKeyImage(1, new Uint8Array(10));
  await new Promise((r) => setImmediate(r));
  await deck.close();
  release();
  await Promise.all([first, queued]); // would hang if the queued upload were dropped unsettled

  writes = 0;
  const pedal = new StreamDeckDevice(transport(0x0086), modelById('pedal')!);
  await pedal.setKeyImage(0, new Uint8Array(10));
  assert.equal(writes, 0);

  assert.equal(summarizeGen1Report('feature', encodeGen1Brightness(55), 6), 'SET brightness=55%');
  assert.equal(summarizeGen1Report('out', encodeGen1KeyImagePages(4, new Uint8Array(5))[0]!, 6), 'KEY 4 page 0 (last)');
  assert.equal(summarizeGen1Report('in', Uint8Array.from([1, 0, 1, 0, 0, 0, 0]), 6), 'KEYS [·■····]');
});
