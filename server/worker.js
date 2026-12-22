// Отдельный процесс: разбор синхронный, а битая демка не должна уронить сервер.
import { extract } from './extract.js';
import { analyze, DemoError } from './analyze.js';

process.once('message', (file) => {
  let reply;
  try {
    reply = { ok: true, result: analyze(extract(file)) };
  } catch (err) {
    console.error(err);
    reply = {
      ok: false,
      error: err instanceof DemoError ? err.message : 'Не удалось прочитать демку. Файл повреждён или его версия не поддерживается.',
    };
  }
  process.send(reply, () => process.exit(0));
});
