drop policy if exists "summon banners read" on public.summon_banners;
create policy "summon banners read" on public.summon_banners
for select to anon,authenticated using (enabled);
drop policy if exists "summon rates read" on public.summon_rates;
create policy "summon rates read" on public.summon_rates
for select to anon,authenticated using (true);
grant select on public.summon_banners,public.summon_rates to anon,authenticated;