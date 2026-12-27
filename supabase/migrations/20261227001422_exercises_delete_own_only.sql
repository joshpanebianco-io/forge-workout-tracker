-- Built-in exercises (user_id is null) are shared by everyone, but any
-- signed-in user could delete one that no workout or routine used. People can
-- now delete only the exercises they created.
alter policy "exercises delete" on public.exercises
  using (user_id = (select auth.uid()));
