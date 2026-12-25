-- Отзывы и агрегированный рейтинг из YClients (страница «О компании» онлайн-записи).
-- Заполняется скриптом web/scripts/sync-yclients-reviews.mjs.
-- Локальные отзывы (таблица reviews) НЕ затираются — в карточке они объединяются.
create table if not exists yclients_reviews (
  barbershop_id int not null references barbershops(id) on delete cascade,
  ext_id bigint not null,
  author text,
  rating smallint,
  text text,
  master_ext_id bigint,
  created_at timestamptz,
  synced_at timestamptz not null default now(),
  primary key (barbershop_id, ext_id)
);
create index if not exists yclients_reviews_shop on yclients_reviews(barbershop_id);

-- Агрегаты YClients по компании (рейтинг и число отзывов на их стороне)
alter table barbershops add column if not exists yc_rating numeric(3, 2);
alter table barbershops add column if not exists yc_reviews_count int;
alter table barbershops add column if not exists yc_reviews_synced_at timestamptz;
