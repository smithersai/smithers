# Security policy

Do not report vulnerabilities in public issues. Use [GitHub private vulnerability reporting](https://github.com/smithersai/smithers/security/advisories/new) for this repository and include reproduction details, affected versions, and impact.

Security review and fixes currently target the 1.0 rewrite on `main`, which npm serves as 1.0.0 release candidates under the `next` tag. Include the release candidate's version or the commit SHA in reports against it; there is no stable 1.0 release yet. A 0.x report should identify its released version separately, because the rewrite does not share the 0.x runtime or database format.
