-- Matching an old best isn't a new record: on a tie, keep the day it was first hit.
create or replace view public.personal_records with (security_invoker = true) as
with set_rows as (
  select
    w.user_id,
    we.exercise_id,
    s.weight_kg,
    s.reps,
    case
      when s.reps <= 1 then s.weight_kg
      when s.reps <= 10 then round(s.weight_kg * 36.0 / (37.0 - s.reps::numeric), 2)
      else round(s.weight_kg * (1.0 + s.reps::numeric / 30.0), 2)
    end as estimated_1rm,
    w.started_at as achieved_at
  from public.sets s
  join public.workout_exercises we on we.id = s.workout_exercise_id
  join public.workouts w on w.id = we.workout_id
  where s.done = true and s.reps > 0 and s.weight_kg > 0
),
ranked as (
  select
    sr.*,
    row_number() over (
      partition by sr.user_id, sr.exercise_id
      order by sr.estimated_1rm desc, sr.achieved_at asc, sr.reps desc
    ) as rn
  from set_rows sr
)
select user_id, exercise_id, weight_kg, reps, estimated_1rm, achieved_at
from ranked
where rn = 1;
