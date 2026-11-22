---
title: Dashboard
---

# Weekly dashboard

```dataview
TASK
FROM "projects"
WHERE !completed AND status != "blocked" AND start < date(today) + dur(1 day)
SORT created ASC
```

```tasks
not done
is not blocked
starts before tomorrow
path includes projects
sort by created
```
