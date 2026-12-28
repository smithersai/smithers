---
"smithers-ci": patch
---

Jobs that set up Julia, Dart, Haskell, Crystal, Clojure or Vim are converted. The workflow `apply` writes runs each job's
own `julia-actions/setup-julia`, `dart-lang/setup-dart`, `haskell-actions/setup`, `crystal-lang/install-crystal`,
`DeLaGuardo/setup-clojure` or `rhysd/action-setup-vim` step, with its inputs and variables, on the runner of that job. A
job with such a step was left out before.
