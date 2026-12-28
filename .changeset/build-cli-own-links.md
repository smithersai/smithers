---
"@smthrs/build-cli": patch
---

A step that reads through links it made and then removed is reused. A test suite that copies a fixture with links to its
dependencies, runs on the copy and deletes it, as XO's does, ended with `was replaced while it was used` and stored no
result, so each run of an unchanged commit ran the whole suite again. The recorder now notes such a read as a read of
the file the link led to at that moment. A link in a directory the run did not make, or one changed while a read was under
way, still stores nothing.
