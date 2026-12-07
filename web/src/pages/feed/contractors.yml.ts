import type { APIRoute } from 'astro';
import { sql } from '../../lib/db';
import { rel } from '../../lib/img';

// Фид «Исполнители» для Яндекс Вебмастера (Услуги и предложения в поиске):
// offer = барбершоп с фото и ценой; sets = страницы городов, районов и метро.
// Спека: https://yandex.ru/support/webmaster/ru/search-appearance/services
const SITE = process.env.SITE_URL || 'https://top-barbershop.com';

const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export const GET: APIRoute = async () => {
  const shops = await sql`
    select b.id, b.slug, b.title, b.address, b.rating::float as rating, coalesce(b.reviews_count, 0) as rc,
           coalesce(b.cover_image, b.gallery->>0) as cover, b.district_id, b.location_id,
           l.name as city, l.path as city_path,
           (select min(s.price_min) from yclients_services s where s.barbershop_id = b.id and s.price_min > 0) as yc_min,
           b.services->>'strizh' as strizh
    from barbershops b join locations l on l.id = b.location_id
    where b.status = 'published' and not coalesce(b.closed, false)`;

  // Оферу обязательны фото и цена
  const offers = shops
    .map((s) => {
      const cover = rel(s.cover);
      const price = s.yc_min != null ? Math.round(Number(s.yc_min)) : parseInt(String(s.strizh || '').replace(/\D/g, ''), 10);
      return cover && price > 0 ? { ...s, cover, price } : null;
    })
    .filter(Boolean) as any[];

  const ids = offers.map((o) => o.id);
  const shopMetro = ids.length
    ? await sql`select bm.barbershop_id, m.id, m.slug, m.name from barbershop_metro bm join metro m on m.id = bm.metro_id where bm.barbershop_id in ${sql(ids)}`
    : [];
  const districtIds = [...new Set(offers.map((o) => o.district_id).filter(Boolean))];
  const districts = districtIds.length
    ? await sql`select d.id, d.slug, d.name, l.path as city_path, l.name as city from districts d join locations l on l.id = d.location_id where d.id in ${sql(districtIds)}`
    : [];
  const cityIds = [...new Set(offers.map((o) => o.location_id))];
  const cities = await sql`select id, name, path from locations where id in ${sql(cityIds)}`;

  const metroByShop = new Map<number, any[]>();
  for (const m of shopMetro) {
    if (!metroByShop.has(m.barbershop_id)) metroByShop.set(m.barbershop_id, []);
    metroByShop.get(m.barbershop_id)!.push(m);
  }
  const districtById = new Map(districts.map((d) => [d.id, d]));

  // Сеты: города, районы, метро (URL сета = страница-список, чей сниппет обогащается)
  const sets: string[] = [];
  for (const c of cities) sets.push(`<set id="c${c.id}"><name>${esc(`Барбершопы — ${c.name}`)}</name><url>${SITE}/location/${c.path}/</url></set>`);
  for (const d of districts) sets.push(`<set id="d${d.id}"><name>${esc(`Барбершопы — ${d.city}, ${d.name}`)}</name><url>${SITE}/rayon/${d.city_path}/${d.slug}/</url></set>`);
  const metrosSeen = new Map<number, any>();
  for (const m of shopMetro) metrosSeen.set(m.id, m);
  for (const m of metrosSeen.values()) sets.push(`<set id="m${m.id}"><name>${esc(`Барбершопы у метро ${m.name}`)}</name><url>${SITE}/metro/${m.slug}/</url></set>`);

  const offerXml = offers
    .map((o) => {
      const setIds = [`c${o.location_id}`];
      if (o.district_id && districtById.has(o.district_id)) setIds.push(`d${o.district_id}`);
      for (const m of metroByShop.get(o.id) || []) setIds.push(`m${m.id}`);
      const rating = o.rating > 0 ? Math.round(o.rating * 10) / 10 : 0;
      const conversion = Math.round((rating * 2 + Math.min(o.rc, 100)) * 10) / 10; // произвольный вес: рейтинг + отзывы
      return `<offer id="b${o.id}">` +
        // Яндекс: в <name> только имя исполнителя / название организации (без адреса и услуг)
        `<name>${esc(o.title)}</name>` +
        `<url>${SITE}/place/${o.slug}/</url>` +
        `<price from="true">${o.price}</price>` +
        `<currencyId>RUR</currencyId>` +
        `<categoryId>15</categoryId>` +
        `<set-ids>${setIds.join(',')}</set-ids>` +
        `<picture>${SITE}${o.cover}</picture>` +
        `<description>${esc(`Барбершоп в городе ${o.city}: мужские стрижки, бритьё, уход за бородой`)}</description>` +
        `<param name="Рейтинг">${rating}</param>` +
        `<param name="Число отзывов">${o.rc}</param>` +
        `<param name="Годы опыта">0</param>` +
        `<param name="Регион">${esc(o.city)}</param>` +
        `<param name="Конверсия">${conversion}</param>` +
        `<param name="Организация">true</param>` +
        `<param name="Выполняется по адресу исполнителя">true</param>` +
        `</offer>`;
    })
    .join('');

  const date = new Date().toISOString().slice(0, 19) + '+03:00';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>` +
    `<yml_catalog date="${date}"><shop>` +
    `<name>TOP BARBERSHOP</name><company>TOP BARBERSHOP</company><url>${SITE}/</url>` +
    `<currencies><currency id="RUR" rate="1"/></currencies>` +
    `<categories><category id="1">Исполнитель</category><category id="15" parentId="1">Красота</category></categories>` +
    `<sets>${sets.join('')}</sets>` +
    `<offers>${offerXml}</offers>` +
    `</shop></yml_catalog>`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
