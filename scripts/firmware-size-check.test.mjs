import assert from 'node:assert/strict';
import test from 'node:test';
import { validateFirmwareImage } from './firmware-size-check.mjs';

function createPartitionTable({ start = 0x10000, size = 0x140000 } = {}) {
  const table = Buffer.alloc(64, 0xff);
  table.writeUInt16LE(0x50aa, 0);
  table[2] = 0;
  table[3] = 0x10;
  table.writeUInt32LE(start, 4);
  table.writeUInt32LE(size, 8);
  table.fill(0, 12, 28);
  table.write('app0', 12, 'ascii');
  table.writeUInt16LE(0xebeb, 32);
  return table;
}

test('accepts a firmware image that fits exactly in its application partition', () => {
  const result = validateFirmwareImage({
    family: 'ESP32',
    partitionTable: createPartitionTable(),
    firmwareAddress: 0x10000,
    firmwareSize: 0x140000,
  });

  assert.equal(result.remainingBytes, 0);
  assert.equal(result.appPartition.label, 'app0');
});

test('rejects a firmware image that overruns its application partition', () => {
  assert.throws(
    () => validateFirmwareImage({
      family: 'ESP32',
      partitionTable: createPartitionTable(),
      firmwareAddress: 0x10000,
      firmwareSize: 0x140001,
    }),
    /ESP32.*excede.*app0.*1 bytes/,
  );
});

test('rejects partition tables without an application at the firmware address', () => {
  assert.throws(
    () => validateFirmwareImage({
      family: 'ESP32',
      partitionTable: createPartitionTable({ start: 0x20000 }),
      firmwareAddress: 0x10000,
      firmwareSize: 0x1000,
    }),
    /No hay una partición de aplicación única/,
  );
});
