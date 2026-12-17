-- Run after `npm run prisma:push` on an existing installation.
-- Give every existing user a private default workspace and associate existing
-- onboarding and analysis records with it before serving workspace-scoped APIs.
BEGIN;
INSERT INTO workspaces (id, name, owner_id, status, profile, created_at, updated_at)
SELECT gen_random_uuid()::text,
       COALESCE(NULLIF(op.step1->>'businessName', ''), u.name || ' Workspace'),
       u.id, 'active',
       CASE WHEN op.user_id IS NULL THEN NULL ELSE COALESCE(op.step1, '{}'::jsonb) || COALESCE(op.step2, '{}'::jsonb) || COALESCE(op.step3, '{}'::jsonb) || COALESCE(op.step4, '{}'::jsonb) END,
       now(), now()
FROM users u
LEFT JOIN onboarding_profiles op ON op.user_id = u.id
WHERE NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner_id = u.id);

INSERT INTO workspace_roles (id, workspace_id, name, system, permissions, created_at)
SELECT gen_random_uuid()::text, w.id, roles.name, true, jsonb_build_object('modules', roles.module_list::jsonb), now()
FROM workspaces w
CROSS JOIN (VALUES
  ('admin', '["*"]'),
  ('manager', '["dashboard","business-profile","knowledge-base","analysis","decisions","approvals","execution","reports","members","audit"]'),
  ('employee', '["dashboard","business-profile","knowledge-base","analysis","decisions","execution"]'),
  ('intern', '["dashboard","knowledge-base","analysis"]')
) AS roles(name, module_list)
WHERE NOT EXISTS (SELECT 1 FROM workspace_roles r WHERE r.workspace_id = w.id AND r.name = roles.name);

INSERT INTO workspace_members (workspace_id, user_id, role_id, created_at)
SELECT w.id, w.owner_id, r.id, now()
FROM workspaces w
JOIN workspace_roles r ON r.workspace_id = w.id AND r.name = 'admin'
ON CONFLICT (workspace_id, user_id) DO NOTHING;

UPDATE onboarding_profiles op SET workspace_id = w.id
FROM workspaces w WHERE w.owner_id = op.user_id AND op.workspace_id IS NULL;
UPDATE analyses a SET workspace_id = w.id
FROM workspaces w WHERE w.owner_id = a.user_id AND a.workspace_id IS NULL;
COMMIT;
