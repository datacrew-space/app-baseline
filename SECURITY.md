# Security policy

## Reporting a vulnerability

Please do not open a public issue or pull request for a security problem.

Use GitHub's private vulnerability reporting: open the
[Security tab](https://github.com/datacrew-space/app-baseline/security) of this
repository and choose **Report a vulnerability**.

Say which part is affected (a scaffold file, a package or a skill) and at which
commit, what an attacker can do, and the steps to reproduce it. Never include a
real credential or anyone's personal data in a report.

## Supported versions

Fixes are made on `main`. Files copied from `scaffold/` do not update
themselves, so an app that copied an affected file has to copy the fix too.
