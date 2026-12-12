# Local shared payroll and Pixel Craft administration

The ordinary Suneth Payroll view stays at http://127.0.0.1:4183/ and uses the existing browser's IndexedDB. The separate Pixel Craft dashboard is at http://127.0.0.1:4183/platform, the company portal at http://127.0.0.1:4183/shared, and the authenticated company payroll at http://127.0.0.1:4183/shared/payroll. The shared service uses a separate SQLite file and synthetic test records only. There is no automatic transfer from the owner's browser workspace.

## Local setup

Node 24 includes the node:sqlite dependency. Start node server.mjs with SUNETH_SHARED_TEST_DB pointing at a local test database file under work/ and, optionally, SUNETH_SHARED_BACKUP_DIR pointing at a separate local test backup directory. SUNETH_PREVIEW_PORT can override the default 4183. Use the exact 127.0.0.1 loopback address for local access and session origin checks.

The integrated test instance uses work/shared-loopback/test.sqlite and work/shared-loopback/backups. The data file and backups contain no browser workspace data. To restart that instance, set those two local paths again before starting the server.

Accounts are provisioned explicitly from the local computer. The shared-setup.mjs command takes DATABASE EMAIL ROLE [COMPANY_ID] [JOB_ID] as arguments and accepts a password of 12 to 256 characters through standard input. Use a secure prompt to supply it. Keep it out of shell arguments, environment variables and saved scripts. Create a synthetic platform-admin first, add a synthetic company from Pixel Craft, then use its company ID for synthetic owner, admin, payroll or employee accounts. An employee account also needs that employee's job ID. No default users are created at startup. Keep any synthetic credentials separate from credentials used elsewhere.

Staff usage counts unique job IDs in the saved roster, unapproved machine/manual attendance and provisioned employee accounts. Paid historical snapshots do not consume new seats by themselves. A scheduled plan applies to later operations on or after its effective date in Sri Lanka. Account changes record a reason and actor. Suspension revokes the company's sessions. Manual, trial and renewal status is account metadata for local tracking.

## Local backup and recovery

The shared service takes a verified backup at startup and every 24 hours while it is running when a backup directory is configured. It checks database integrity, foreign keys and payroll payloads, and excludes session tokens. Backup files contain password hashes and private payroll data. Protect the directory using OS access controls and encrypted storage appropriate for the environment.

To practice recovery, copy the verified backup to a separate test database path and start a separate loopback instance on an unused port. Reauthenticate and compare known synthetic approved records before using that copy. There is no automatic replacement of a running database, retention cleanup, or external backup transfer.

## Gates before real use

- Keep the loopback service local until hosting is explicitly approved. Configure HTTPS and secure cookies, secret handling, credential recovery, MFA and rate limiting before shared internet access. Have an independent person review tenant boundaries and deployment. Set monitoring, encrypted backup retention and a tested recovery drill. The local service currently has no admin self-service password-reset flow.
- Reconcile the first real payroll month with the owner from source punches through payable hours, earnings, adjustments and contributions. Confirm the company's actual policy and applicability of legal rules before any real approval or data migration.
- Provisioning real tenants, sending external messages or collecting payments requires separate authorization. The platform dashboard has no payment processing or external notification connection.
