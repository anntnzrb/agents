# Monitoring & Debugging

## Logs

```bash
vercel logs --deployment <deployment-id>                # runtime logs for one deployment
vercel logs --environment production --since 1h         # filter by environment and time
vercel logs --query 'level:error AND timeout'           # KQL filter and search
vercel logs requests --query 'httpStatus >= 500'        # CDN and static request records
```

`vercel logs` runs a query over a time window. `--follow` is deprecated and returns results instead of streaming. Older flags such as `--source` and `--search` are gone; use `--query`.

## Inspecting Deployments

```bash
vercel inspect <url>               # deployment details
vercel inspect <url> --wait        # wait for completion
vercel inspect <url> --logs        # show build logs
```

## `vercel curl`: Access Preview Deployments

**Use `vercel curl` to access preview deploys.** It handles deployment protection automatically; no need to disable protection or manage bypass secrets.

```bash
vercel curl /api/health --deployment $PREVIEW_URL
vercel curl /api/data --deployment $PREVIEW_URL -- -X POST -d '{"key":"value"}'
```

**Do not disable deployment protection.** Use `vercel curl` instead.

## Finding Regressions

`vercel bisect` performs a binary search across deployments to find which one introduced a problem:

```bash
vercel bisect --good <url> --bad <url> --path /api/users
vercel bisect --run ./test-script.sh    # automated testing
```

## Cache

```bash
vercel cache purge                    # purge CDN cache
vercel cache invalidate --tag mytag   # invalidate by cache tag
```
