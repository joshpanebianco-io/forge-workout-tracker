-- Only the sign-up trigger runs this. Triggers don't need the permission, so
-- sign-ups are unaffected; it just can't be called through the API any more.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
