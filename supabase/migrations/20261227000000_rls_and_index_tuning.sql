-- Performance only: who can see or change what is identical before and after.
--
-- 1. Access rules call auth.uid() once per row. Wrapping it as
--    (select auth.uid()) lets Postgres evaluate it once per query.
-- 2. Four foreign keys have no index, so lookups by exercise or routine scan
--    the whole table.

begin;

alter policy "exercise_overrides read"   on public.exercise_overrides using (user_id = (select auth.uid()));
alter policy "exercise_overrides insert" on public.exercise_overrides with check (user_id = (select auth.uid()));
alter policy "exercise_overrides update" on public.exercise_overrides using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter policy "exercise_overrides delete" on public.exercise_overrides using (user_id = (select auth.uid()));

alter policy "exercises read"   on public.exercises using (user_id is null or user_id = (select auth.uid()));
alter policy "exercises insert" on public.exercises with check (user_id = (select auth.uid()));
alter policy "exercises update" on public.exercises using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter policy "exercises delete" on public.exercises using (user_id is null or user_id = (select auth.uid()));

alter policy "profiles self read"   on public.profiles using (id = (select auth.uid()));
alter policy "profiles self insert" on public.profiles with check (id = (select auth.uid()));
alter policy "profiles self update" on public.profiles using (id = (select auth.uid()));

alter policy "routines all" on public.routines using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter policy "workouts all" on public.workouts using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "routine_exercises all" on public.routine_exercises
  using      (exists (select 1 from public.routines r where r.id = routine_exercises.routine_id and r.user_id = (select auth.uid())))
  with check (exists (select 1 from public.routines r where r.id = routine_exercises.routine_id and r.user_id = (select auth.uid())));

alter policy "workout_exercises all" on public.workout_exercises
  using      (exists (select 1 from public.workouts w where w.id = workout_exercises.workout_id and w.user_id = (select auth.uid())))
  with check (exists (select 1 from public.workouts w where w.id = workout_exercises.workout_id and w.user_id = (select auth.uid())));

alter policy "sets all" on public.sets
  using      (exists (select 1 from public.workout_exercises we join public.workouts w on w.id = we.workout_id
                      where we.id = sets.workout_exercise_id and w.user_id = (select auth.uid())))
  with check (exists (select 1 from public.workout_exercises we join public.workouts w on w.id = we.workout_id
                      where we.id = sets.workout_exercise_id and w.user_id = (select auth.uid())));

create index if not exists workout_exercises_exercise_idx  on public.workout_exercises (exercise_id);
create index if not exists routine_exercises_exercise_idx  on public.routine_exercises (exercise_id);
create index if not exists exercise_overrides_exercise_idx on public.exercise_overrides (exercise_id);
create index if not exists workouts_routine_idx            on public.workouts (routine_id);

commit;
