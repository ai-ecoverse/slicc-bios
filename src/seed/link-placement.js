export const PLACEMENT_MIN = '1.94.0';
export const PLACEMENT_UPDATE = `Update the SLICC app, or use slicc CLI ${PLACEMENT_MIN} or later, then reconnect and retry.`;

const connections = new WeakMap();
const decoder = new TextDecoder('utf-8', { fatal: true });
const invalid = () => new Error('EPROTO: invalid CDP placement stream');

export const linkWitness = (connection) => connections.get(connection);

export function placementReceiver(connection, nonce) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw invalid();
  const prefix = Uint8Array.from(nonce.match(/../g), (byte) => Number.parseInt(byte, 16));
  let generation = 0n;
  let sequence = 0n;
  let epoch = {};
  const issued = new WeakSet();
  connections.set(connection, {
    epoch: () => epoch,
    current: (record, from) =>
      issued.has(record) &&
      record.epoch === epoch &&
      (!from || (issued.has(from) && from.epoch === epoch && from.seq < record.seq)),
  });
  return {
    end() {
      epoch = null;
    },
    receive(bytes) {
      if (!epoch || bytes.length < 33 || !prefix.every((b, i) => bytes[i + 1] === b))
        throw invalid();
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const gen = view.getBigUint64(17);
      const seq = view.getBigUint64(25);
      if (seq !== ++sequence) throw invalid();
      if (bytes[0] === 2 && bytes.length === 33 && gen === generation + 1n) {
        generation = gen;
        epoch = {};
        return;
      }
      if (
        bytes[0] !== 1 ||
        gen !== generation ||
        bytes.length <= 35 ||
        ![1, 2, 3].includes(bytes[33]) ||
        bytes[34] > 1
      )
        throw invalid();
      let stamp = { unmodified: bytes[34] === 1 };
      if (bytes[33] === 1 && bytes[34] === 1) {
        stamp = { epoch, seq };
        issued.add(stamp);
      }
      connection.onmessage?.(decoder.decode(bytes.subarray(35)), stamp);
    },
  };
}
