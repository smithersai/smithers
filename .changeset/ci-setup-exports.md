---
"smithers-ci": patch
---

Steps in the workflow `apply` writes get the variables their job's setup action exports. Without
`TERRAFORM_CLI_PATH`, every `terraform` command after `hashicorp/setup-terraform` failed, because the action's wrapper
could not find the program. `LEIN_HOME`, `DOTNET_ROOT`, `R_LIBS_USER`, `PUB_CACHE`, `VENV` and Composer's settings are
passed on in the same way.
