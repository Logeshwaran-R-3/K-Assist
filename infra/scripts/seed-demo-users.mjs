// Batch 3 dev-only: seed the three demo Cognito users (Retailer / Supplier
// / Staff) behind the app's demo OTP (123456) screen. Development only —
// this creates USER_PASSWORD_AUTH accounts in the demo-auth pool; it must
// never run against a pool with real SMS/EUM configuration.
//
// Usage (operator shell with AWS SSO profile):
//   $env:KASSIST_COGNITO_POOL_ID = '<BusinessUserPoolId output>'
//   $env:KASSIST_DEMO_PASSWORD = '<demo password, min 8 chars>'
//   node infra/scripts/seed-demo-users.mjs
// Idempotent: existing users get password reset + group re-added.
import { execFileSync } from 'node:child_process';

const poolId = process.env.KASSIST_COGNITO_POOL_ID;
const password = process.env.KASSIST_DEMO_PASSWORD;
const profile = process.env.AWS_PROFILE || 'kassist';
const region = process.env.AWS_REGION || 'ap-south-1';
if (!poolId) { console.error('KASSIST_COGNITO_POOL_ID is required'); process.exit(1); }
if (!password || password.length < 8) { console.error('KASSIST_DEMO_PASSWORD (>=8 chars) is required'); process.exit(1); }

const USERS = [
  { username: '+919000000001', name: 'Demo Retailer', accountType: 'Retailer', group: 'retailers' },
  { username: '+919000000002', name: 'Demo Supplier', accountType: 'Supplier', group: 'suppliers' },
  { username: '+919000000003', name: 'Demo Staff', accountType: 'Staff', group: 'staff' },
];

function aws(...args) {
  return execFileSync('aws', [...args, '--profile', profile, '--region', region, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

for (const u of USERS) {
  try {
    aws('cognito-idp', 'admin-create-user', '--user-pool-id', poolId, '--username', u.username,
      '--message-action', 'SUPPRESS',
      '--user-attributes', `Name=name,Value=${u.name}`, `Name=phone_number,Value=${u.username}`,
      'Name=phone_number_verified,Value=true', `Name=custom:account_type,Value=${u.accountType}`);
    console.log(`${u.username}: created`);
  } catch (e) {
    const err = String(e.stderr ?? '');
    if (/UsernameExistsException/.test(err)) console.log(`${u.username}: exists`);
    else { console.error(`${u.username}: create failed\n${err}`); process.exit(1); }
  }
  aws('cognito-idp', 'admin-set-user-password', '--user-pool-id', poolId, '--username', u.username, '--password', password, '--permanent');
  aws('cognito-idp', 'admin-add-user-to-group', '--user-pool-id', poolId, '--username', u.username, '--group-name', u.group);
  console.log(`${u.username}: password set, group ${u.group}`);
}
console.log('seed-demo-users: done (3 users)');
