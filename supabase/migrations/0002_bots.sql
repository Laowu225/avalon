alter table players add column bot bool not null default false;
alter table rooms add column bsay text;

create function _confirm_ready(p_code text, p_uid uuid) returns void language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'ready' or not (p_uid = any(r.turn)) then return; end if;
  update players set ready = true where room = p_code and user_id = p_uid;
  if not exists(select 1 from players where room = p_code and user_id = any(r.turn) and not ready) then
    update rooms set phase = 'team' where code = p_code;
  end if;
end $$;

create function _propose_team(p_code text, p_uid uuid, p_team uuid[]) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; need int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'team' or r.turn[r.leader + 1] <> p_uid then raise exception '现在不是你组队'; end if;
  need := team_size(array_length(r.turn, 1), r.q);
  if (select count(distinct t) from unnest(p_team) t where t = any(r.turn)) <> need or array_length(p_team, 1) <> need then
    raise exception '队伍人数不对';
  end if;
  update players set voted = false, qdone = false where room = p_code;
  update ballots set vote = null, qv = null where room = p_code;
  update rooms set team = p_team, phase = 'vote' where code = p_code;
end $$;

create function _cast_vote(p_code text, p_uid uuid, p_vote text) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; v jsonb; y int; tot int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'vote' or not (p_uid = any(r.turn)) or p_vote not in ('y', 'n') then raise exception '现在不能投票'; end if;
  insert into ballots(room, user_id, vote) values (p_code, p_uid, p_vote)
    on conflict (room, user_id) do update set vote = excluded.vote;
  update players set voted = true where room = p_code and user_id = p_uid;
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

create function _quest_vote(p_code text, p_uid uuid, p_v text) returns void language plpgsql security definer set search_path = public as $$
declare r rooms; fails int; need int; nres text[]; s int; f int;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'quest' or not (p_uid = any(r.team)) or p_v not in ('s', 'f') then raise exception '你不在任务队伍中'; end if;
  if p_v = 'f' and (select role from roles where room = p_code and user_id = p_uid) in ('merlin', 'percival', 'loyal') then
    p_v := 's';
  end if;
  insert into ballots(room, user_id, qv) values (p_code, p_uid, p_v)
    on conflict (room, user_id) do update set qv = excluded.qv;
  update players set qdone = true where room = p_code and user_id = p_uid;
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

create function _assassinate(p_code text, p_uid uuid, p_target uuid) returns void language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  select * into r from rooms where code = p_code for update;
  if r.phase <> 'assassin' or (select role from roles where room = p_code and user_id = p_uid) is distinct from 'assassin' then
    raise exception '你不能刺杀';
  end if;
  update rooms set phase = 'over', target = p_target,
    winner = case when (select role from roles where room = p_code and user_id = p_target) = 'merlin' then 'bad' else 'good' end
    where code = p_code;
end $$;

create or replace function confirm_ready(p_code text) returns void language sql security definer set search_path = public as $$
  select _confirm_ready(p_code, auth.uid())
$$;
create or replace function propose_team(p_code text, p_team uuid[]) returns void language sql security definer set search_path = public as $$
  select _propose_team(p_code, auth.uid(), p_team)
$$;
create or replace function cast_vote(p_code text, p_vote text) returns void language sql security definer set search_path = public as $$
  select _cast_vote(p_code, auth.uid(), p_vote)
$$;
create or replace function quest_vote(p_code text, p_v text) returns void language sql security definer set search_path = public as $$
  select _quest_vote(p_code, auth.uid(), p_v)
$$;
create or replace function assassinate(p_code text, p_target uuid) returns void language sql security definer set search_path = public as $$
  select _assassinate(p_code, auth.uid(), p_target)
$$;

create or replace function leave_room(p_code text) returns void language plpgsql security definer set search_path = public as $$
begin
  delete from players where room = p_code and user_id = auth.uid();
  if not exists(select 1 from players where room = p_code and not bot) then
    delete from rooms where code = p_code;
  else
    update rooms set host = (select user_id from players where room = p_code and not bot limit 1) where code = p_code and host = auth.uid();
  end if;
end $$;

create function _known_evil(p_code text, p_uid uuid) returns uuid[] language sql security definer set search_path = public as $$
  select coalesce(array_agg(user_id), '{}'::uuid[]) from roles
  where room = p_code and user_id <> p_uid and (
    ((select role from roles where room = p_code and user_id = p_uid) = 'merlin' and role in ('assassin', 'morgana', 'oberon', 'minion'))
    or ((select role from roles where room = p_code and user_id = p_uid) in ('assassin', 'morgana', 'mordred', 'minion') and role in ('assassin', 'morgana', 'mordred', 'minion'))
  )
$$;

create function add_bot(p_code text) returns void language plpgsql security definer set search_path = public as $$
declare n text;
begin
  if not exists(select 1 from rooms where code = p_code and host = auth.uid() and phase = 'lobby') then
    raise exception '只有房主可以在大厅添加机器人';
  end if;
  if (select count(*) from players where room = p_code) >= 10 then raise exception '房间已满'; end if;
  select x into n from unnest(array['小明','阿杰','Lily','老王','小美','Kevin','阿宝','Tina','大壮','Amy']) x
    where not exists(select 1 from players where room = p_code and name = x) limit 1;
  insert into players(room, user_id, name, bot) values (p_code, gen_random_uuid(), coalesce(n, '机器人'), true);
end $$;

create function remove_bot(p_code text, p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists(select 1 from rooms where code = p_code and host = auth.uid()) then raise exception '只有房主可以移除'; end if;
  delete from players where room = p_code and user_id = p_id and bot;
end $$;

create function bot_step(p_code text) returns void language plpgsql security definer set search_path = public as $$
declare
  r rooms; b record; lid uuid; tgt uuid; need int; ev uuid[]; team uuid[]; brole text; hasbad bool; yes bool;
  lines text[]; mark text;
  badroles text[] := array['assassin', 'morgana', 'mordred', 'oberon', 'minion'];
begin
  if not exists(select 1 from players where room = p_code and user_id = auth.uid()) then return; end if;
  select * into r from rooms where code = p_code;
  if r.code is null then return; end if;

  if r.phase = 'ready' then
    for b in select user_id from players where room = p_code and bot and not ready loop
      begin perform _confirm_ready(p_code, b.user_id); exception when others then null; end;
    end loop;

  elsif r.phase = 'team' then
    select user_id into lid from players where room = p_code and bot and user_id = r.turn[r.leader + 1];
    if lid is not null then
      need := team_size(array_length(r.turn, 1), r.q);
      ev := _known_evil(p_code, lid);
      select array[lid] || coalesce(array_agg(u), '{}'::uuid[]) into team
        from (select u from unnest(r.turn) u where u <> lid order by (u = any(ev)), random() limit need - 1) s;
      begin perform _propose_team(p_code, lid, team); exception when others then null; end;
    end if;

  elsif r.phase = 'vote' then
    mark := format('%s-%s-%s', r.q, r.rej, md5(r.team::text));
    if coalesce(r.bsay, '') <> mark then
      update rooms set bsay = mark where code = p_code;
      for b in select user_id, name from players where room = p_code and bot and user_id = any(r.turn) order by random() limit 2 loop
        select role into brole from roles where room = p_code and user_id = b.user_id;
        lines := case when brole = any(badroles)
          then array['我觉得这队没问题', '这队很稳，直接过', '先过一下再说', '我信大家']
          else array['这队我觉得可以', '我先投赞成，看看结果', '有点担心，但先试一轮', '队长选得不错'] end;
        insert into chat(room, user_id, name, body)
          values (p_code, b.user_id, b.name, lines[1 + floor(random() * array_length(lines, 1))::int]);
      end loop;
      return;
    end if;
    for b in select user_id from players where room = p_code and bot and not voted and user_id = any(r.turn) loop
      select role into brole from roles where room = p_code and user_id = b.user_id;
      ev := _known_evil(p_code, b.user_id);
      if brole = any(badroles) then
        hasbad := exists(select 1 from roles where room = p_code and user_id = any(r.team) and role = any(badroles));
        yes := case when hasbad then true when r.rej >= 4 then false else random() < 0.4 end;
      else
        yes := case
          when b.user_id = any(r.team) then true
          when r.rej >= 4 then true
          when exists(select 1 from unnest(ev) e where e = any(r.team)) then random() < 0.1
          else random() < 0.8 end;
      end if;
      begin perform _cast_vote(p_code, b.user_id, case when yes then 'y' else 'n' end); exception when others then null; end;
    end loop;

  elsif r.phase = 'quest' then
    for b in select user_id from players where room = p_code and bot and not qdone and user_id = any(r.team) loop
      select role into brole from roles where room = p_code and user_id = b.user_id;
      begin
        perform _quest_vote(p_code, b.user_id,
          case when brole = any(badroles) and random() < (case when r.q = 0 then 0.35 else 0.75 end) then 'f' else 's' end);
      exception when others then null; end;
    end loop;

  elsif r.phase = 'assassin' then
    select ro.user_id into lid from roles ro join players p on p.room = ro.room and p.user_id = ro.user_id
      where ro.room = p_code and ro.role = 'assassin' and p.bot;
    if lid is not null then
      ev := _known_evil(p_code, lid);
      select u into tgt from unnest(r.turn) u where u <> lid and not (u = any(ev)) order by random() limit 1;
      begin perform _assassinate(p_code, lid, tgt); exception when others then null; end;
    end if;
  end if;
end $$;

revoke execute on function _confirm_ready(text, uuid), _propose_team(text, uuid, uuid[]), _cast_vote(text, uuid, text),
  _quest_vote(text, uuid, text), _assassinate(text, uuid, uuid), _known_evil(text, uuid) from public, anon, authenticated;
revoke execute on function add_bot(text), remove_bot(text, uuid), bot_step(text) from public, anon;
grant execute on function add_bot(text), remove_bot(text, uuid), bot_step(text) to authenticated;
