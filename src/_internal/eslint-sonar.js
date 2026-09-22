import sonarjs from 'eslint-plugin-sonarjs'

/**
 * The SonarSource rules (`eslint-plugin-sonarjs`) the platform lints with — the static-analysis
 * half of the Checkup `sonar` check (RFC 0038 §5.5).
 *
 * Two deliberate choices:
 *
 * - **Everything is `warn`.** A rule firing must never fail `npm run lint` or the pre-commit
 *   hook: these rules judge shape as well as correctness, and a false positive that blocks a
 *   commit would leave the agent stuck with no way out but to disable the rule. Checkup reads
 *   them from the same report and turns them into findings the user can triage, fix or waive.
 * - **The bug and security set is taken from the plugin, not listed here.** Every rule the plugin
 *   marks as a `problem` (a bug, or a security weakness) and recommends is switched on, so a
 *   plugin upgrade brings its new rules with it. Rules needing type-aware linting are left out:
 *   this config has no `projectService`, and eslint errors out on a rule that asks for one.
 */
function bugsAndSecurity() {
  const selected = Object.entries(sonarjs.rules).filter(([, rule]) => {
    const docs = rule.meta?.docs ?? {}
    return (
      rule.meta?.type === 'problem' && docs.recommended === true && !docs.requiresTypeChecking && !rule.meta?.deprecated
    )
  })
  return Object.fromEntries(selected.map(([name]) => [`sonarjs/${name}`, 'warn']))
}

/**
 * The smells worth a finding, hand-picked. The plugin recommends ~85 more, most of them style
 * (`todo-tag`, `elseif-without-else`, naming) that would bury the list above in noise — and the
 * conventions the project is actually held to are the agent's rubric, not Sonar's.
 */
const SMELLS = [
  'cognitive-complexity',
  'no-dead-store',
  'no-duplicated-branches',
  'no-gratuitous-expressions',
  'no-identical-functions',
  'no-ignored-exceptions',
  'no-invariant-returns',
  'no-redundant-assignments',
  'no-uniq-key',
  'no-unused-collection',
  'super-linear-regex',
]

/**
 * Security hotspots that only ask "is this safe here?" — and in a test or a build config the
 * answer is always yes: `Math.random()` makes a unique test email, `os.tmpdir()` holds a
 * fixture, a test signs a JWT with a throwaway key. Off there, so the list is left with code
 * that runs in production. The bug rules stay on everywhere: a broken assertion is still a bug.
 */
const HOTSPOTS_OUTSIDE_PRODUCTION = [
  'hardcoded-secret-signatures',
  'hashing',
  'insecure-jwt-token',
  'no-clear-text-protocols',
  'no-hardcoded-passwords',
  'no-hardcoded-secrets',
  'no-os-command-from-path',
  'pseudo-random',
  'publicly-writable-directories',
]

const NOT_PRODUCTION = ['**/*.test.ts', '**/*.spec.ts', '**/tests/**', '**/test/**', '**/*.config.ts', 'scripts/**']

export default [
  {
    files: ['**/*.ts'],
    plugins: { sonarjs },
    rules: {
      ...bugsAndSecurity(),
      ...Object.fromEntries(SMELLS.map((name) => [`sonarjs/${name}`, 'warn'])),
    },
  },
  {
    files: NOT_PRODUCTION,
    rules: Object.fromEntries(HOTSPOTS_OUTSIDE_PRODUCTION.map((name) => [`sonarjs/${name}`, 'off'])),
  },
]
