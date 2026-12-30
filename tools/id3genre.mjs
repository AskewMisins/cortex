// Minimal, lossless ID3v2.3/2.4 genre writer: replaces (or adds/removes) only the TCON frame and keeps
// every other frame byte-for-byte. If the new tag fits in the old tag's space (padding), only the tag
// area is rewritten in place; otherwise the file is rebuilt via a temp file and renamed over the original.
import fs from 'node:fs';

const syncsafe = (b, o) => (b[o] & 0x7f) << 21 | (b[o + 1] & 0x7f) << 14 | (b[o + 2] & 0x7f) << 7 | (b[o + 3] & 0x7f);
const toSyncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

function tconFrame(genre, version) {
  let enc, text;
  if ([...genre].every((c) => c.charCodeAt(0) < 256)) { enc = 0; text = Buffer.from(genre, 'latin1'); }
  else if (version === 4) { enc = 3; text = Buffer.from(genre, 'utf8'); }
  else { enc = 1; text = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(genre, 'utf16le')]); }
  const data = Buffer.concat([Buffer.from([enc]), text]);
  const h = Buffer.alloc(10);
  h.write('TCON', 0, 'latin1');
  if (version === 4) toSyncsafe(data.length).copy(h, 4); else h.writeUInt32BE(data.length, 4);
  return Buffer.concat([h, data]);
}

// genre '' removes the TCON frame. Returns 'inplace' | 'rebuilt' | 'skipped:<why>'.
export function writeGenre(file, genre) {
  const fd = fs.openSync(file, 'r+');
  try {
    const head = Buffer.alloc(10);
    fs.readSync(fd, head, 0, 10, 0);
    if (head.toString('latin1', 0, 3) !== 'ID3') return 'skipped:no ID3v2 tag';
    const version = head[3];
    const flags = head[5];
    if (version !== 3 && version !== 4) return `skipped:ID3v2.${version}`;
    if (flags & 0xd0) return 'skipped:unsync/extended/footer flags';
    const tagSize = syncsafe(head, 6);
    const body = Buffer.alloc(tagSize);
    fs.readSync(fd, body, 0, tagSize, 10);

    const frames = [];
    let pos = 0;
    while (pos + 10 <= tagSize) {
      if (body[pos] === 0) break; // padding
      const id = body.toString('latin1', pos, pos + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) return 'skipped:unparseable frame';
      const size = version === 4 ? syncsafe(body, pos + 4) : body.readUInt32BE(pos + 4);
      if (pos + 10 + size > tagSize) return 'skipped:frame overruns tag';
      frames.push({ id, raw: body.subarray(pos, pos + 10 + size) });
      pos += 10 + size;
    }

    const kept = frames.filter((f) => f.id !== 'TCON').map((f) => f.raw);
    if (genre) kept.push(tconFrame(genre, version));
    const newBody = Buffer.concat(kept);

    if (newBody.length <= tagSize) {
      const out = Buffer.alloc(tagSize); // zero padding
      newBody.copy(out);
      fs.writeSync(fd, out, 0, tagSize, 10);
      return 'inplace';
    }
    // rebuild: new header + body + padding, then the audio as-is
    const pad = 2048;
    const newSize = newBody.length + pad;
    const newHead = Buffer.from(head);
    toSyncsafe(newSize).copy(newHead, 6);
    const tmp = file + '.genre-tmp';
    const out = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(out, newHead);
      fs.writeSync(out, newBody);
      fs.writeSync(out, Buffer.alloc(pad));
      const st = fs.fstatSync(fd);
      const chunk = Buffer.alloc(1 << 20);
      for (let p = 10 + tagSize; p < st.size;) {
        const n = fs.readSync(fd, chunk, 0, chunk.length, p);
        if (!n) break;
        fs.writeSync(out, chunk, 0, n);
        p += n;
      }
    } finally { fs.closeSync(out); }
    fs.renameSync(tmp, file);
    return 'rebuilt';
  } finally { fs.closeSync(fd); }
}
