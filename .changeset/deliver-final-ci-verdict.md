---
"smithers-ci": patch
---

Pull request reports keep the final verdict when GitHub's reply is lost or a
server error hides it. The reporter reads the check and comment back before it
sends them again, so an update GitHub shows is not repeated. A workflow that
tests a merge commit now reports its result after the base branch moves. A new
push still cancels the old attempt's check.
