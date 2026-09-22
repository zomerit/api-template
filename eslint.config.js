import base from './src/_internal/eslint.config.js'
import sonar from './src/_internal/eslint-sonar.js'

export default [
  ...base,
  // SonarSource's bug and security rules, all as warnings (see the file) — Checkup reports
  // them as findings you can fix or waive; they never fail a build or block a commit.
  ...sonar,
  {
    rules: {
      // 🔥 override or add extra rules here
    },
  },
]
