// PreToolUse hook (fs_write, str_replace): refuses to write a Stripe secret or webhook secret into any file that is
// not a gitignored .env file. Reads the tool call as JSON on stdin; exit 2 blocks the call.
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let call = {};
try {
  call = JSON.parse(raw);
} catch {}
const input = call.tool_input ?? call.toolInput ?? call.input ?? call;
const path = String(input.path ?? input.file_path ?? '');
const text = [input.text, input.newStr, input.content]
  .filter((v) => typeof v === 'string')
  .join('\n');
const isEnv = /(^|[\\/])\.env(\.[a-z]+)?$/i.test(path) && !/\.env\.example$/i.test(path);
if (!isEnv && /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{16,}/.test(text)) {
  console.error(
    `Blocked: ${path || 'this file'} would contain a Stripe secret. Keep secrets in the gitignored .env.`,
  );
  process.exit(2);
}
