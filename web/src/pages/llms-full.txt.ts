import type { APIRoute } from 'astro';
import { sql } from '../lib/db';
import { strip, clip } from '../lib/text';

// llms-full.txt — полная текстовая выгрузка ключевого контента для LLM-краулеров.
const SITE = process.env.SITE_URL || 'https://top-barbershop.com';

export const GET: APIRoute = async () => {
  const [total, cityRows, chainRows, posts] = await Promise.all([
    sql`select count(*)::int as c from barbershops where status = 'published' and not coalesce(closed, false)`.then((r) => r[0].c),
    sql`select l.name, l.path, count(*)::int as c from barbershops b join locations l on l.id = b.location_id
        where b.status = 'published' and not coalesce(b.closed, false) group by l.name, l.path order by c desc`,
    sql`select c.name, c.slug, count(*)::int as c from barbershops b join chains c on c.id = b.chain_id
        where b.status = 'published' and not coalesce(b.closed, false) group by c.name, c.slug order by c desc limit 30`,
    sql`select slug, title, excerpt, published_at from posts where status = 'published' order by published_at desc limit 60`,
  ]);

  const date = new Date().toISOString().slice(0, 10);
  const out: string[] = [];
  out.push(`# TOP BARBERSHOP — полная выгрузка (${date})`);
  out.push('');
  out.push('> Каталог барбершопов России и СНГ: адреса, цены, отзывы, рейтинги и онлайн-запись. Только мужские парикмахерские. Работает с 2016 года.');
  out.push('');
  out.push(`В каталоге ${total} барбершопов в ${cityRows.length} городах. По каждому: адрес, цены (мужская стрижка, бритьё, борода), фото, рейтинг, отзывы, мастера, онлайн-запись. Карточка барбершопа: ${SITE}/place/<slug>/.`);
  out.push('');
  out.push('## Города (число барбершопов)');
  out.push('');
  for (const c of cityRows) out.push(`- ${c.name}: ${c.c} — ${SITE}/location/${c.path}/`);
  out.push('');
  out.push('## Сети барбершопов (число филиалов)');
  out.push('');
  for (const c of chainRows) out.push(`- ${c.name}: ${c.c} — ${SITE}/all/${c.slug}/`);
  out.push('');
  out.push('## Статьи журнала (последние 60)');
  out.push('');
  for (const p of posts) {
    out.push(`### ${p.title}`);
    out.push(`${SITE}/${p.slug}/`);
    const ex = clip(strip(p.excerpt || ''), 400);
    if (ex) out.push(ex);
    out.push('');
  }
  out.push('## Для владельцев барбершопов');
  out.push('');
  out.push(`Размещение в каталоге бесплатное: ${SITE}/add/. Платное продвижение (PRO, топ города): ${SITE}/tarify/.`);
  out.push('');
  return new Response(out.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
};
