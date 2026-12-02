import type { APIRoute } from 'astro';
import { analyzeFace, matchHaircuts, neuroOn } from '../../../lib/neuro';
import { rateLimited, sameOrigin, ipOf } from '../../../lib/forms';
import { FACES } from '../../../lib/haircuts';

const MAX = 8 * 1024 * 1024;
const OK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const POST: APIRoute = async ({ request }) => {
  if (!neuroOn()) return Response.json({ error: 'Сервис временно недоступен' }, { status: 503 });
  if (!sameOrigin(request)) return Response.json({ error: 'Forbidden' }, { status: 403 });
  if (rateLimited(`neuro:${ipOf(request)}`, 6, 86400)) return Response.json({ error: 'Бесплатный лимит исчерпан: 6 фото в сутки. Попробуйте завтра.' }, { status: 429 });

  let form: FormData;
  try { form = await request.formData(); } catch { return Response.json({ error: 'Некорректный запрос' }, { status: 400 }); }
  if (String(form.get('website_url') || '')) return Response.json({ error: 'Spam' }, { status: 400 }); // honeypot

  const file = form.get('photo');
  if (!(file instanceof File) || !file.size) return Response.json({ error: 'Загрузите фото' }, { status: 400 });
  if (!OK_TYPES.includes(file.type)) return Response.json({ error: 'Нужен JPEG, PNG или WebP' }, { status: 400 });
  if (file.size > MAX) return Response.json({ error: 'Фото больше 8 МБ' }, { status: 400 });

  const buf = Buffer.from(await file.arrayBuffer());
  const dataUrl = `data:${file.type};base64,${buf.toString('base64')}`;

  try {
    const scan = await analyzeFace(dataUrl);
    const cuts = matchHaircuts(scan, {
      len: String(form.get('len') || ''),
      hair: String(form.get('hair') || ''),
      style: String(form.get('style') || ''),
    });
    return Response.json({
      face: scan.face,
      faceName: FACES[scan.face].name,
      note: scan.note,
      hairType: scan.hairType,
      hairLen: scan.hairLen,
      cuts,
    });
  } catch (e) {
    return Response.json({ error: 'Не удалось проанализировать фото. Попробуйте другое.' }, { status: 502 });
  }
};
