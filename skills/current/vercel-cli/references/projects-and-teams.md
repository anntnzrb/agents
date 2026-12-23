# Projects & Teams

## Projects

```bash
vercel project list                  # list projects
vercel project create my-project     # create project
vercel project inspect my-app        # inspect project
vercel project remove my-app         # remove project
```

## Deployments

```bash
vercel list                          # list deployments
vercel list --status READY           # filter by status
vercel list --meta gitBranch=main    # filter by metadata
vercel inspect <url>                 # deployment details
vercel remove <name|id>              # remove deployments
vercel remove my-app --safe          # skip aliased deployments
```

## Teams

```bash
vercel whoami                        # current user and team
vercel teams list                    # list teams
vercel teams switch                  # interactive team picker
vercel teams switch my-team          # switch by slug
vercel teams invite user@example.com # invite member
```

## Scoping

Use `--scope` on any command to target a specific team:

```bash
vercel deploy --scope my-team
```
