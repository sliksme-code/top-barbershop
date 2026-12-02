import type { APIRoute } from 'astro';
import { sql } from '../../../lib/db';
import { sameOrigin, rateLimited, ipOf, str } from '../../../lib/forms';
import { sendMail, ADMIN_EMAIL } from '../../../lib/mail';

// Лид «Скачать приложение»: телефон сохраняем в app_leads (таблица в Postgres).
export const POST: APIRoute = async ({ request }) => {
  if (!sameOrigin(request)) return Response.json({ error: 'Forbidden' }, { status: 403 });
  if (rateLimited(`lead:${ipOf(request)}`, 5, 86400)) return Response.json({ error: 'Слишком много заявок. Попробуйте завтра.' }, { status: 429 });

  let form: FormData;
  try { form = await request.formData(); } catch { return Response.json({ error: 'Некорректный запрос' }, { status: 400 }); }
  if (str(form, 'website_url')) return Response.json({ error: 'Spam' }, { status: 400 }); // honeypot

  const digits = str(form, 'phone', 32).replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return Response.json({ error: 'Введите номер телефона' }, { status: 400 });

  try {
    await sql`insert into app_leads (phone, user_ip) values (${'+' + digits}, ${ipOf(request)})`;
    if (ADMIN_EMAIL) sendMail(ADMIN_EMAIL, 'Лид: приложение «Нейро образ»', `Телефон: +${digits}\nIP: ${ipOf(request)}\nИсточник: /neyro-obraz/ (лимит исчерпан)`);
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: 'Не удалось сохранить. Попробуйте позже.' }, { status: 502 });
  }
};
