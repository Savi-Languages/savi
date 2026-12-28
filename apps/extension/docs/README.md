# Extension documentation

The [Docusaurus](https://docusaurus.io/) site has its own dependencies
and Yarn lockfile. It uses the Yarn version shipped in the parent extension
project. Run the following commands from `apps/extension/docs`.

```sh
node ../.yarn/releases/yarn-3.2.0.cjs install --immutable
node ../.yarn/releases/yarn-3.2.0.cjs build
```

Use `node ../.yarn/releases/yarn-3.2.0.cjs start` to preview changes.
Keep the site lockfile separate from the extension package lock.
