-- Every time an exercise's best was beaten, not just the current record, so a
-- past month's PR count stays put when a later month beats it. At most one per
-- exercise per workout; the first time an exercise is logged counts.
create view public.pr_history with (security_invoker = true) as
with lifts as (
  select
    w.user_id,
    we.exercise_id,
    we.workout_id,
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
tops as (
  select distinct on (user_id, exercise_id, workout_id) *
  from lifts
  order by user_id, exercise_id, workout_id, estimated_1rm desc, reps desc
),
compared as (
  select
    tops.*,
    max(estimated_1rm) over (
      partition by user_id, exercise_id
      order by achieved_at, workout_id
      rows between unbounded preceding and 1 preceding
    ) as previous_best
  from tops
)
select user_id, exercise_id, weight_kg, reps, estimated_1rm, achieved_at
from compared
where previous_best is null or estimated_1rm > previous_best;
