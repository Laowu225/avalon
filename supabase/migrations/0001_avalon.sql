create table rooms(
  code text primary key,
  host uuid not null,
  phase text not null default 'lobby',
  q int not null default 0,
  leader int not null default 0,
  rej int not null default 0,
  results text[] not null default '{}',
  turn uuid[] not null default '{}',
  team uuid[] not null default '{}',
  votes jsonb not null default '{}',
  last_q jsonb,
  winner text,
  target uuid,
  opts jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create table players(
  room text references rooms(code) on delete cascade,
  user_id uuid,
  name text not null,
  ready bool not null default false,
  voted bool not null default false,
  qdone bool not null default false,
  primary key(room,user_id)
);
create table roles(
  room text references rooms(code) on delete cascade,
  user_id uuid,
  role text not null,
  primary key(room,user_id)
);
create table ballots(
  room text references rooms(code) on delete cascade,
  user_id uuid,
  vote text,
  qv text,
  primary key(room,user_id)
);
create table chat(
  id bigint generated always as identity primary key,
  room text references rooms(code) on delete cascade,
  user_id uuid not null,
  name text not null,
  body text not null,
  created_at timestamptz not null default now()
);

alter table rooms enable row level security;
alter table players enable row level security;
alter table roles enable row level security;
alter table ballots enable row level security;
alter table chat enable row level security;

create policy rooms_read on rooms for select to authenticated using (true);
create policy players_read on players for select to authenticated using (true);
create policy roles_read on roles for select to authenticated using (
  user_id = auth.uid() or exists(select 1 from rooms r where r.code = roles.room and r.phase = 'over')
);
create policy chat_read on chat for select to authenticated using (true);
create policy chat_insert on chat for insert to authenticated with check (
  user_id = auth.uid() and exists(select 1 from players p where p.room = chat.room and p.user_id = auth.uid())
);
create policy chat_delete on chat for delete to authenticated using (
  exists(select 1 from players p where p.room = chat.room and p.user_id = auth.uid())
);

alter table chat replica identity full;
alter table players replica identity full;
alter table rooms replica identity full;
alter publication supabase_realtime add table rooms, players, chat;

create function team_size(n int, q int) returns int language sql immutable as $$
  select (case n when 5 then array[2,3,2,3,3] when 6 then array[2,3,4,3,4] when 7 then array[2,3,3,4,4] else array[3,4,4,5,5] end)[q + 1]
$$;

create function join_room(p_code text, p_name text) returns void language plpgsql security definer set search_path = public as $$
begin
  p_code := upper(left(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g'), 6));
  if p_code = '' or btrim(p_name) = '' then raise exception '昵称和房间码不能为空'; end if;
  insert into rooms(code, host) values (p_code, auth.uid()) on conflict do nothing;
  insert into players(room, user_id, name) values (p_code, auth.uid(), left(btrim(p_name), 12))
    on conflict (room, user_id) do update set name = excluded.name;
end $$;

create function leave_room(p_code text) returns void language plpgsql security definer set search_path = public as $$
begin
  delete from players where room = p_code and user_id = auth.uid();
  if not exists(select 1 from players where room = p_code) then
    delete from rooms where code = p_code;
  else
    update rooms set host = (select user_id from players where room = p_code limit 1) where code = p_code and host = auth.uid();
  end if;
end $$;

create function start_game(p_code text, p_opts jsonb) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; ids uuid[]; n int; nb int; good text[]; bad text[]; rs text[]; i int;
begin
  select * into r from rooms where code = p_code for update;
  if r.host <> auth.uid() then raise exception '只有房主可以开始'; end if;
  select array_agg(user_id order by random()) into ids from players where room = p_code;
  n := coalesce(array_length(ids, 1), 0);
  if n < 5 or n > 10 then raise exception '需要 5 到 10 位玩家'; end if;
  nb := case n when 5 then 2 when 6 then 2 when 7 then 3 when 8 then 3 when 9 then 3 else 4 end;
  good := array['merlin']; bad := array['assassin'];
  if coalesce((p_opts->>'percival')::bool, false) then good := good || 'percival'; bad := bad || 'morgana'; end if;
  if coalesce((p_opts->>'mordred')::bool, false) then bad := bad || 'mordred'; end if;
  if coalesce((p_opts->>'oberon')::bool, false) then bad := bad || 'oberon'; end if;
  bad := bad[1:nb]; good := good[1:n - nb];
  while array_length(good, 1) < n - nb loop good := good || 'loyal'; end loop;
  while array_length(bad, 1) < nb loop bad := bad || 'minion'; end loop;
  select array_agg(x order by random()) into rs from unnest(good || bad) x;
  delete from roles where room = p_code;
  delete from ballots where room = p_code;
  for i in 1..n loop insert into roles values (p_code, ids[i], rs[i]); end loop;
  update players set ready = false, voted = false, qdone = false where room = p_code;
  update rooms set phase = 'ready', q = 0, leader = 0, rej = 0, results = '{}', turn = ids, team = '{}',
    votes = '{}', last_q = null, winner = null, target = null, opts = p_opts where code = p_code;
end $$;

create function confirm_ready(p_code text) returns void language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'ready' or not (auth.uid() = any(r.turn)) then return; end if;
  update players set ready = true where room = p_code and user_id = auth.uid();
  if not exists(select 1 from players where room = p_code and user_id = any(r.turn) and not ready) then
    update rooms set phase = 'team' where code = p_code;
  end if;
end $$;

create function propose_team(p_code text, p_team uuid[]) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; need int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'team' or r.turn[r.leader + 1] <> auth.uid() then raise exception '现在不是你组队'; end if;
  need := team_size(array_length(r.turn, 1), r.q);
  if (select count(distinct t) from unnest(p_team) t where t = any(r.turn)) <> need or array_length(p_team, 1) <> need then
    raise exception '队伍人数不对';
  end if;
  update players set voted = false, qdone = false where room = p_code;
  update ballots set vote = null, qv = null where room = p_code;
  update rooms set team = p_team, phase = 'vote' where code = p_code;
end $$;

create function cast_vote(p_code text, p_vote text) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; v jsonb; y int; tot int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'vote' or not (auth.uid() = any(r.turn)) or p_vote not in ('y', 'n') then raise exception '现在不能投票'; end if;
  insert into ballots(room, user_id, vote) values (p_code, auth.uid(), p_vote)
    on conflict (room, user_id) do update set vote = excluded.vote;
  update players set voted = true where room = p_code and user_id = auth.uid();
  if exists(select 1 from players where room = p_code and user_id = any(r.turn) and not voted) then return; end if;
  select jsonb_object_agg(user_id, vote), count(*) filter (where vote = 'y'), count(*)
    into v, y, tot from ballots where room = p_code and user_id = any(r.turn);
  update ballots set vote = null where room = p_code;
  update players set voted = false, qdone = false where room = p_code;
  if y * 2 > tot then
    update rooms set phase = 'quest', votes = v where code = p_code;
  elsif r.rej + 1 >= 5 then
    update rooms set phase = 'over', winner = 'bad', votes = v, rej = r.rej + 1, team = '{}' where code = p_code;
  else
    update rooms set phase = 'team', votes = v, rej = r.rej + 1, team = '{}',
      leader = (r.leader + 1) % array_length(r.turn, 1) where code = p_code;
  end if;
end $$;

create function quest_vote(p_code text, p_v text) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; fails int; need int; nres text[]; s int; f int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'quest' or not (auth.uid() = any(r.team)) or p_v not in ('s', 'f') then raise exception '你不在任务队伍中'; end if;
  if p_v = 'f' and (select role from roles where room = p_code and user_id = auth.uid()) in ('merlin', 'percival', 'loyal') then
    p_v := 's';
  end if;
  insert into ballots(room, user_id, qv) values (p_code, auth.uid(), p_v)
    on conflict (room, user_id) do update set qv = excluded.qv;
  update players set qdone = true where room = p_code and user_id = auth.uid();
  if exists(select 1 from players where room = p_code and user_id = any(r.team) and not qdone) then return; end if;
  select count(*) into fails from ballots where room = p_code and user_id = any(r.team) and qv = 'f';
  need := case when r.q = 3 and array_length(r.turn, 1) >= 7 then 2 else 1 end;
  nres := r.results || (case when fails >= need then 'f' else 's' end);
  s := (select count(*) from unnest(nres) x where x = 's');
  f := array_length(nres, 1) - s;
  update ballots set qv = null where room = p_code;
  update players set qdone = false, voted = false where room = p_code;
  update rooms set results = nres, last_q = jsonb_build_object('fails', fails, 'n', array_length(r.team, 1)),
    team = '{}', rej = 0,
    phase = case when s >= 3 then 'assassin' when f >= 3 then 'over' else 'team' end,
    winner = case when f >= 3 then 'bad' else null end,
    q = case when s >= 3 or f >= 3 then r.q else r.q + 1 end,
    leader = (r.leader + 1) % array_length(r.turn, 1)
    where code = p_code;
end $$;

create function assassinate(p_code text, p_target uuid) returns void language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'assassin' or (select role from roles where room = p_code and user_id = auth.uid()) is distinct from 'assassin' then
    raise exception '你不能刺杀';
  end if;
  update rooms set phase = 'over', target = p_target,
    winner = case when (select role from roles where room = p_code and user_id = p_target) = 'merlin' then 'bad' else 'good' end
    where code = p_code;
end $$;

create function reset_room(p_code text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists(select 1 from rooms where code = p_code and host = auth.uid()) then raise exception '只有房主可以重开'; end if;
  delete from roles where room = p_code;
  delete from ballots where room = p_code;
  update players set ready = false, voted = false, qdone = false where room = p_code;
  update rooms set phase = 'lobby', q = 0, leader = 0, rej = 0, results = '{}', turn = '{}', team = '{}',
    votes = '{}', last_q = null, winner = null, target = null where code = p_code;
end $$;

create function my_info(p_code text) returns jsonb language plpgsql security definer set search_path = public as $$
declare me text; seen uuid[]; label text;
begin
  select role into me from roles where room = p_code and user_id = auth.uid();
  if me is null then return null; end if;
  if me = 'merlin' then
    label := '你看到的坏人（莫德雷德除外）';
    select array_agg(user_id order by random()) into seen from roles where room = p_code and role in ('assassin', 'morgana', 'oberon', 'minion');
  elsif me = 'percival' then
    label := '这两人中有一位是梅林，另一位是莫甘娜';
    select array_agg(user_id order by random()) into seen from roles where room = p_code and role in ('merlin', 'morgana');
  elsif me in ('assassin', 'morgana', 'mordred', 'minion') then
    label := '你的同伙';
    select array_agg(user_id) into seen from roles where room = p_code and user_id <> auth.uid() and role in ('assassin', 'morgana', 'mordred', 'minion');
  end if;
  return jsonb_build_object('role', me, 'label', label, 'seen', coalesce(seen, '{}'));
end $$;

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
