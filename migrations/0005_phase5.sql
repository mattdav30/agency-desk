-- Phase 5: news radar, site watch, platform status, posting rhythm.
alter table news_items add column draft text;

create table sites (
  id integer primary key autoincrement,
  name text not null,
  url text not null default '',
  client_id integer references clients(id) on delete set null,
  kind text not null default 'web',          -- web, or self for Agency Desk itself
  status text not null default 'unknown',    -- unknown, up, down
  fails integer not null default 0,
  since text,
  created_at text not null default (datetime('now'))
);

create table site_checks (
  id integer primary key autoincrement,
  site_id integer not null references sites(id) on delete cascade,
  ok integer not null,
  http_status integer,
  ms integer,
  note text,
  checked_at text not null default (datetime('now'))
);
create index site_checks_site on site_checks(site_id, checked_at);

create table site_outages (
  id integer primary key autoincrement,
  site_id integer not null references sites(id) on delete cascade,
  started_at text not null,
  ended_at text
);

create table platform_issues (
  id integer primary key autoincrement,
  platform text not null,
  ext_id text not null,
  title text not null,
  part text not null default 'other',        -- reporting, delivery, creation, other
  started_at text,
  ended_at text,
  url text,
  emailed_start integer not null default 0,
  emailed_end integer not null default 0,
  unique (platform, ext_id)
);

create table page_rhythms (
  id integer primary key autoincrement,
  name text not null,
  client_id integer references clients(id) on delete set null,
  every_days integer not null default 7,
  last_posted text
);

insert into sites (name, url, kind) values ('Agency Desk', 'https://agency-desk.matthew-davenport30.workers.dev', 'self');
insert into sites (name, url) values ('matthewdavenport.au', 'https://matthewdavenport.au');
insert into sites (name, url) values ('Wedding RSVP site', '');
insert into sites (name, url) values ('Dunellan Lodge site', '');

insert into news_topics (name, brief) select 'Coal Australia', 'Thermal and metallurgical coal, exports and prices, Queensland and NSW mines and approvals, jobs and royalties, policy, the energy grid, and companies like BHP, Glencore, Whitehaven, Yancoal, New Hope and Stanmore.'
where not exists (select 1 from news_topics);
