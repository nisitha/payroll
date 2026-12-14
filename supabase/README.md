# GRO Market employee portal

The portal publishes an employee-specific view of a payroll month from the owner’s existing browser workspace. No CSV or full workspace backup is uploaded. The employee view uses Supabase Auth and reads the rows allowed by the database policies.

## Test deployment

1. Apply the migrations in order to the dedicated Payrol project. If the first migration was already run in the Dashboard SQL Editor, apply only the second.
2. Deploy the `register-payroll-employee` Edge Function with the configuration in this directory. Signup starts before the employee has an Auth session. The function validates the one-time Register Number itself and uses Supabase’s built-in server-side keys.
3. Put the project's **publishable** key in `portal-config.mjs`. Build with `node deploy/build-pages.mjs`. The service-role key belongs in the Edge runtime.
4. Create a test owner in **Authentication → Users**. Then associate the existing Auth user with a test company using the user's UUID. The owner signs in with that Auth account under **Workspace settings → Manage employee access**. Supabase Dashboard sign-in is separate from the app's owner sign-in.

```sql
insert into public.payroll_companies (name, owner_id)
values ('GRO Market Test', '<auth-user-uuid>');
```

Use a browser with a synthetic payroll month and publish it from the owner screen. Issue separate Register Numbers for two fixture employees, then register each employee using a different password. Use the company portal link and Employee ID for later sign-ins. Compare the two accounts and verify that each receives only its own monthly and daily rows. The employee print view is available for approved published months.
