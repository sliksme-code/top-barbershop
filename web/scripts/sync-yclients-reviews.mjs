#!/usr/bin/env node
// Синхронизация отзывов и агрегированного рейтинга из YClients.
//
// Запуск на сервере (перед этим применить migration/app/012_yclients_reviews.sql):
//   cd /opt/top-barbershop && set -a && . ./.env && set +a
//   docker compose exec -T web node scripts/sync-yclients-reviews.mjs
//
// Источник: публичный эндпоинт страницы «О компании» онлайн-записи:
//   GET https://api.yclients.ru/api/v1/comments/{company_id}?staff_id=-1&count=100000
// (гостевой токен виджета, те же данные, что видит посетитель страницы).
//
// Локальные отзывы (таблица reviews) не трогаем: пишем только yclients_reviews
// и агрегаты yc_rating / yc_reviews_count в barbershops.
//
// Параметры:
//   --limit N    максимум барбершопов за прогон (по умолчанию 500)
//   --delay MS   пауза между компаниями (по умолчанию 300)
//   --force      синхронизировать заново даже свежие (иначе — раз в 3 дней)
//   --slug SLUG  только один барбершоп (отладка)

import postgres from 'postgres';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? a.push([x.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]) : a, a), [])
);
const LIMIT = Number(args.limit || 500);
const DELAY = Number(args.delay || 300);
const FORCE = 'force' in args;
const ONLY_SLUG = args.slug || null;

const TOKEN = process.env.YCLIENTS_GUEST_TOKEN || 'gtcwf654agufy25gsadh';
const DSN = process.env.DATABASE_URL || process.env.PG_DSN;
if (!DSN) { console.error('Нет DATABASE_URL/PG_DSN'); process.exit(1); }
const sql = postgres(DSN, { max: 2 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getComments(companyId, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`https://api.yclients.ru/api/v1/comments/${companyId}?staff_id=-1&count=100000`, {
        headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) return await r.json();
      if (r.status === 404) return [];
    } catch {}
    await sleep(1000 * (i + 1));
  }
  return null;
}

try {
  const shops = await sql`
    select id, slug, yclients_company_id
    from barbershops
    where status = 'published' and yclients_company_id is not null
      ${FORCE ? sql`` : sql`and (yc_reviews_synced_at is null or yc_reviews_synced_at < now() - interval '3 days')`}
      ${ONLY_SLUG ? sql`and slug = ${ONLY_SLUG}` : sql``}
    order by yc_reviews_synced_at nulls first
    limit ${LIMIT}`;
  console.log(`К синхронизации: ${shops.length}`);

  let done = 0, empty = 0, failed = 0;
  for (const s of shops) {
    await sleep(DELAY);
    const comments = await getComments(s.yclients_company_id);
    if (comments === null) { failed++; continue; }

    const rated = comments.filter((c) => c.rating >= 1 && c.rating <= 5);
    const avg = rated.length ? Math.round((rated.reduce((a, c) => a + c.rating, 0) / rated.length) * 100) / 100 : null;

    await sql.begin(async (t) => {
      for (const c of comments) {
        await t`
          insert into yclients_reviews (barbershop_id, ext_id, author, rating, text, master_ext_id, created_at)
          values (${s.id}, ${c.id}, ${c.user_name || null}, ${c.rating || null}, ${c.text || null},
                  ${c.master_id || null}, ${c.date || null})
          on conflict (barbershop_id, ext_id) do update set
            author = excluded.author, rating = excluded.rating, text = excluded.text, synced_at = now()`;
      }
      await t`
        update barbershops set yc_rating = ${avg}, yc_reviews_count = ${comments.length}, yc_reviews_synced_at = now()
        where id = ${s.id}`;
    });
    if (!comments.length) empty++;
    done++;
    if (done % 50 === 0) console.log(`…${done}`);
  }
  console.log(`Готово: ${done} синхронизировано (${empty} без отзывов), ошибок ${failed}`);
} finally {
  await sql.end();
}
