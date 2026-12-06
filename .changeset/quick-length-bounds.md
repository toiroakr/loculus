---
"loculus": patch
"@loculus/rolldown": patch
---

Skip string length counting when `value.length` already decides a min/max bound, and let the Rolldown plugin inline scalar array element checks.
