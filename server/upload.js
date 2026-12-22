import fs from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const CS2_MAGIC = Buffer.from('PBDEMS2\0', 'latin1');
const CSGO_MAGIC = Buffer.from('HL2DEMO\0', 'latin1');

export class UploadError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function checkDemo(head) {
  if (head.equals(CS2_MAGIC)) return;
  if (head.equals(CSGO_MAGIC)) throw new UploadError('Это демка CS:GO. Поддерживаются только демки CS2.', 415);
  throw new UploadError('Это не демка CS2. Нужен распакованный файл .dem.', 415);
}

function checkMp4(head) {
  if (head.toString('latin1', 4, 8) !== 'ftyp') throw new UploadError('Это не видео MP4.', 415);
}

export const saveDemo = (stream, target) => saveUpload(stream, target, checkDemo);
export const saveClip = (stream, target) => saveUpload(stream, target, checkMp4);

const HEAD_BYTES = 8;

/** Пишет поток на диск и проверяет сигнатуру по первым байтам, не дожидаясь конца файла. */
async function saveUpload(stream, target, checkHead) {
  let head = Buffer.alloc(0);
  let checked = false;
  const check = new Transform({
    transform(chunk, _enc, done) {
      if (!checked) {
        head = Buffer.concat([head, chunk]);
        if (head.length < HEAD_BYTES) return done();
        try {
          checkHead(head.subarray(0, HEAD_BYTES));
        } catch (err) {
          return done(err);
        }
        checked = true;
        return done(null, head);
      }
      done(null, chunk);
    },
    flush(done) {
      done(checked ? null : new UploadError('Файл пустой или повреждён.', 415));
    },
  });
  try {
    await pipeline(stream, check, fs.createWriteStream(target, { flags: 'wx' }));
    if (stream.truncated) throw new UploadError('Файл слишком большой.', 413);
  } catch (err) {
    await fs.promises.rm(target, { force: true });
    throw err;
  }
}
