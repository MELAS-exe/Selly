// PostFileSave hook: warns when a source or doc file mentions what this product removed (Bitcoin, Lightning, Nostr,
// sats, wallets, country-specific copy). The spec is .kiro/specs/stripe-email-auth. Informational: exit 0.
import { readFileSync } from 'node:fs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let call = {};
try {
  call = JSON.parse(raw);
} catch {}
const path = String(call.file_path ?? call.path ?? call.tool_input?.path ?? '');
if (!path || /[\\/](\.kiro|node_modules|migrations)[\\/]|pnpm-lock|packages[\\/]money/.test(path))
  process.exit(0);
let text = '';
try {
  text = readFileSync(path, 'utf8');
} catch {
  process.exit(0);
}
const banned =
  /bitcoin|lightning|\bnwc\b|nostr|bolt11|\bsats?\b|\bbtc\b|lnurl|senegal|dakar|wolof|orange money|fcfa/gi;
const hits = [...new Set(text.match(banned) ?? [])];
if (hits.length) console.error(`Spec check: ${path} mentions removed concepts: ${hits.join(', ')}`);
