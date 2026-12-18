const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n & 0xffff);
  return b;
};
const i16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const zeros = (n) => Buffer.alloc(n);
const cat = (...parts) => Buffer.concat(parts);

const EM = 1000;

function head() {
  return cat(
    u32(0x00010000),
    u32(0x00010000),
    u32(0),
    u32(0x5f0f3cf5),
    u16(0x000b),
    u16(EM),
    zeros(8),
    zeros(8),
    i16(50),
    i16(0),
    i16(450),
    i16(700),
    u16(0),
    u16(8),
    i16(2),
    i16(0),
    i16(0)
  );
}

function hhea() {
  return cat(
    u32(0x00010000),
    i16(800),
    i16(-200),
    i16(0),
    u16(500),
    i16(0),
    i16(0),
    i16(0),
    i16(1),
    i16(0),
    i16(0),
    zeros(8),
    i16(0),
    u16(1)
  );
}

function maxp() {
  return cat(u32(0x00010000), u16(1), u16(4), u16(1), u16(0), u16(0), u16(2), zeros(16));
}

function os2(weight) {
  return cat(
    u16(4),
    i16(500),
    u16(weight),
    u16(5),
    u16(0),
    i16(650),
    i16(600),
    i16(0),
    i16(75),
    i16(650),
    i16(600),
    i16(0),
    i16(350),
    i16(50),
    i16(250),
    i16(0),
    zeros(10),
    zeros(16),
    Buffer.from('NONE'),
    u16(weight >= 700 ? 0x20 : 0x40),
    u16(0x20),
    u16(0xffff),
    i16(800),
    i16(-200),
    i16(0),
    u16(800),
    u16(200),
    zeros(8),
    i16(0),
    i16(700),
    u16(0),
    u16(32),
    u16(0)
  );
}

function cmap() {
  const subtable = cat(
    u16(4),
    u16(24),
    u16(0),
    u16(2),
    u16(2),
    u16(0),
    u16(0),
    u16(0xffff),
    u16(0),
    u16(0xffff),
    i16(1),
    u16(0)
  );
  return cat(u16(0), u16(1), u16(3), u16(1), u32(12), subtable);
}

function name(family, style) {
  const records = [
    [1, family],
    [2, style],
    [4, `${family} ${style}`],
    [6, `${family.replaceAll(' ', '')}-${style}`],
  ];
  const strings = records.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  const header = cat(u16(0), u16(records.length), u16(6 + records.length * 12));
  let offset = 0;
  const entries = records.map(([id], i) => {
    const entry = cat(u16(3), u16(1), u16(0x409), u16(id), u16(strings[i].length), u16(offset));
    offset += strings[i].length;
    return entry;
  });
  return cat(header, ...entries, ...strings);
}

function post() {
  return cat(u32(0x00030000), u32(0), i16(-100), i16(50), u32(0), zeros(16));
}

function glyf() {
  return cat(
    i16(1),
    i16(50),
    i16(0),
    i16(450),
    i16(700),
    u16(3),
    u16(0),
    Buffer.from([1, 1, 1, 1]),
    i16(50),
    i16(400),
    i16(0),
    i16(-400),
    i16(0),
    i16(0),
    i16(700),
    i16(0),
    zeros(2)
  );
}

const pad = (b) => (b.length % 4 ? cat(b, zeros(4 - (b.length % 4))) : b);

function checksum(b) {
  const padded = pad(b);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

export function fixtureFont({ family = 'Fixture', style = 'Regular', weight = 400 } = {}) {
  const tables = {
    'OS/2': os2(weight),
    cmap: cmap(),
    glyf: glyf(),
    head: head(),
    hhea: hhea(),
    hmtx: cat(u16(500), i16(50)),
    loca: cat(u16(0), u16(glyf().length / 2)),
    maxp: maxp(),
    name: name(family, style),
    post: post(),
  };
  const tags = Object.keys(tables).sort();
  const count = tags.length;
  const power = 2 ** Math.floor(Math.log2(count));
  const directory = cat(
    u32(0x00010000),
    u16(count),
    u16(power * 16),
    u16(Math.log2(power)),
    u16(count * 16 - power * 16)
  );
  let offset = 12 + count * 16;
  const records = [];
  const bodies = [];
  for (const tag of tags) {
    const body = tables[tag];
    records.push(
      cat(Buffer.from(tag.padEnd(4, ' ')), u32(checksum(body)), u32(offset), u32(body.length))
    );
    bodies.push(pad(body));
    offset += pad(body).length;
  }
  const font = cat(directory, ...records, ...bodies);
  const at =
    12 + count * 16 + bodies.slice(0, tags.indexOf('head')).reduce((n, b) => n + b.length, 0);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, at + 8);
  return font;
}
