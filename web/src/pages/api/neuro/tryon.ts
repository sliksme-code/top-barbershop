import type { APIRoute } from 'astro';
import { tryOnImage, neuroOn } from '../../../lib/neuro';
import { rateLimited, sameOrigin, ipOf } from '../../../lib/forms';
import { HAIRCUTS } from '../../../lib/haircuts';

const MAX = 8 * 1024 * 1024;
const OK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const POST: APIRoute = async ({ request }) => {
  if (!neuroOn()) return Response.json({ error: 'Сервис временно недоступен' }, { status: 503 });
  if (!sameOrigin(request)) return Response.json({ error: 'Forbidden' }, { status: 403 });
  if (rateLimited(`tryon:${ipOf(request)}`, 3, 86400)) return Response.json({ error: 'Генерация образа доступна 3 раза в сутки. Попробуйте завтра.' }, { status: 429 });

  let form: FormData;
  try { form = await request.formData(); } catch { return Response.json({ error: 'Некорректный запрос' }, { status: 400 }); }

  const slug = String(form.get('slug') || '');
  const cut = HAIRCUTS[slug];
  if (!cut) return Response.json({ error: 'Неизвестная стрижка' }, { status: 400 });

  const file = form.get('photo');
  if (!(file instanceof File) || !file.size) return Response.json({ error: 'Загрузите фото' }, { status: 400 });
  if (!OK_TYPES.includes(file.type)) return Response.json({ error: 'Нужен JPEG, PNG или WebP' }, { status: 400 });
  if (file.size > MAX) return Response.json({ error: 'Фото больше 8 МБ' }, { status: 400 });

  const buf = Buffer.from(await file.arrayBuffer());
  try {
    const image = await tryOnImage(buf, file.type, cut.name, `сверху: ${cut.top}; бока: ${cut.sides}`);
    return Response.json({ image });
  } catch {
    return Response.json({ error: 'Не удалось сгенерировать образ. Попробуйте позже.' }, { status: 502 });
  }
};
