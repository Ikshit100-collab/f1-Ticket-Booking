# Seed & Calendar Data Notes

- `001_initial_legacy.sql` contained 9 sample 2026 Grand Prix entries and 3 demo promo codes (`PETRONAS15`, `SILVER10`, `W16VIP`).
- `002_production_upgrade.sql` **automatically deactivates** those demo promo codes (`active = false`, `is_demo = true`) and marks sample race rows with `data_source = 'sample_seed'`.
- Before opening live public ticket sales, import verified season rounds, dates, time zones, and session schedules via the **Admin Dashboard** or a licensed official calendar feed.
- Do **not** insert demo customer accounts, test passwords, or fake payment records into a production Supabase project.
- To promote your own account to `super_admin`, run in the Supabase SQL Editor (replacing with your real user UUID from **Authentication → Users**):

```sql
insert into public.user_roles (user_id, role)
values ('YOUR-AUTH-USER-UUID', 'super_admin')
on conflict (user_id) do update set role = 'super_admin';
```
