# Integrations

Integrations are third-party services provisioned through the Vercel Marketplace, such as databases, KV stores, authentication, and observability. Adding one creates the resource and injects its environment variables into the linked project, so prefer it over setting those variables by hand.

Run `vercel integration <command> --help` for every flag. `vercel integration resource` and `vercel integration-resource` manage individual resources.

## Find and add

```bash
vercel integration discover postgres --json            # search the Marketplace
vercel integration add <slug> --help                   # products, plans, and metadata for one integration
vercel integration add <slug>                          # provision and connect; alias: vercel install
vercel integration add <slug>/<product>                # required when an integration has several products
vercel integration add <slug> --name my-db -e production -e preview
vercel integration add <slug> --meta region=us-east-1 --billing-plan <plan-id>
vercel integration guide <slug> --framework nextjs     # setup guide
```

- Without `--environment`, the resource connects to every environment.
- After provisioning, the CLI runs `vercel env pull`. `--no-env-pull` skips that, and `--no-connect` skips both.
- `--prefix NEON2_` avoids a name collision with an existing resource.
- `--installation <id>` selects one of several installations.
- A first install can require a person to accept terms in a browser. Do not end the process while it waits. When the CLI says setup must finish in the browser, tell the user.

## Inspect

```bash
vercel integration list                                # resources in the linked project
vercel integration list --all --integration <slug>     # across the team
vercel integration balance <slug>                      # prepaid plans only
vercel integration open <slug>                         # provider dashboard
```

## Disconnect and remove

```bash
vercel integration-resource disconnect <resource> [project]
vercel integration-resource remove <resource> --disconnect-all
vercel integration remove <slug>                       # after its resources are gone
```

Disconnecting removes the environment variables from the project and keeps the resource. Removing a resource deletes it at the provider permanently.

An agent that runs one of these commands without approval gets `confirmation_required` and exit code 2. Show the user the preview in `data.effects`, then rerun with `--confirm-name <name>` only after they approve. Agents cannot use the deprecated `--yes` for this.
